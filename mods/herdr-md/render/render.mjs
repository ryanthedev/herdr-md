// Batch renderer for the md viewer: TeX -> SVG (MathJax, no browser) and
// Mermaid -> PNG (merman-cli, a native Mermaid renderer; no browser).
//   node render.mjs jobs.json | '<jobs JSON>'   ->  prints [{ out, w, h, error? }] (w/h in CSS px)
// jobs: [{ kind: "math" | "mermaid", src, out, color, font, display?, scale? }]
// scale: Mermaid's device pixel ratio (default 2; the zoom overlay asks for 4).
// A job whose `out` exists is skipped (outputs are named by content hash).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// The mod passes a path to a jobs file: Herdr's exec() won't start a program given
// an argument of about 1 KB or more. Inline JSON still works for running it by hand.
const arg = process.argv[2] ?? "[]";
const jobs = JSON.parse(arg.trimStart().startsWith("[") ? arg : fs.readFileSync(arg, "utf8"));
const results = [];

function pngSize(buf) { return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; }
function svgSize(svg, exPx) {
  const w = svg.match(/width="([\d.]+)ex"/), h = svg.match(/height="([\d.]+)ex"/);
  return { w: Math.ceil(+w[1] * exPx), h: Math.ceil(+h[1] * exPx) };
}

// ---- math ----
let tex;
async function math(job) {
  if (!tex) {
    const { mathjax } = await import("mathjax-full/js/mathjax.js");
    const { TeX } = await import("mathjax-full/js/input/tex.js");
    const { SVG } = await import("mathjax-full/js/output/svg.js");
    const { liteAdaptor } = await import("mathjax-full/js/adaptors/liteAdaptor.js");
    const { RegisterHTMLHandler } = await import("mathjax-full/js/handlers/html.js");
    const { AllPackages } = await import("mathjax-full/js/input/tex/AllPackages.js");
    const adaptor = liteAdaptor(); RegisterHTMLHandler(adaptor);
    const doc = mathjax.document("", { InputJax: new TeX({ packages: AllPackages }), OutputJax: new SVG({ fontCache: "none" }) });
    tex = (src, display) => adaptor.innerHTML(doc.convert(src, { display }));
  }
  let svg = tex(job.src, !job.inline && job.display !== false);
  if (/data-mjx-error|merror/.test(svg)) throw new Error("TeX error");
  svg = svg.replace(/currentColor/g, job.color || "#c0caf5");
  if (!/xmlns=/.test(svg)) svg = svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  if (job.inline) return inlineSvg(job, svg);
  fs.writeFileSync(job.out, svg);
  // ~9.5px per ex at the viewer's 19px display-math size.
  return svgSize(svg, job.exPx || 9.5);
}

// Inline math sits in a line of text, which centers an image on the line
// (`center` px above the baseline). Pad the SVG so its baseline lands on the
// text's, and size it in px.
function inlineSvg(job, svg) {
  const exPx = job.exPx || 7.5, { w, h } = svgSize(svg, exPx);
  const depth = +(svg.match(/vertical-align:\s*(-?[\d.]+)ex/)?.[1] ?? 0) * -exPx;
  const vb = svg.match(/viewBox="([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/).slice(1).map(Number);
  const unit = vb[3] / h, above = h - depth, center = job.center ?? exPx * 0.66;
  // Centered, the image's middle is at `center`: above - center must equal half its height.
  const top = Math.max(0, h - 2 * (above - center)), bottom = Math.max(0, 2 * (above - center) - h);
  const H = h + top + bottom;
  svg = svg.replace(/viewBox="[^"]*"/, `viewBox="${vb[0]} ${vb[1] - top * unit} ${vb[2]} ${H * unit}"`)
    .replace(/width="[\d.]+ex"/, `width="${w}"`).replace(/height="[\d.]+ex"/, `height="${H}"`)
    .replace(/ style="[^"]*"/, "");
  fs.writeFileSync(job.out, svg);
  return { w, h: H };
}

// ---- mermaid ----
// merman-cli: https://github.com/Latias94/merman. A Herdr started from the Dock
// lacks cargo's and Homebrew's bin on PATH, so those are searched too.
const EXE = process.platform === "win32" ? ".exe" : "";
const SEARCH = [...(process.env.PATH || "").split(path.delimiter), path.join(os.homedir(), ".cargo", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
function which(name) {
  return SEARCH.map(d => d && path.join(d, name + EXE)).find(p => p && fs.existsSync(p));
}
let merman;
function mermanCli() {
  merman ??= [process.env.MERMAN_CLI].find(p => p && fs.existsSync(p)) || which("merman-cli");
  if (!merman) throw new Error("Mermaid needs merman-cli: cargo install merman-cli, or a release from github.com/Latias94/merman (or set MERMAN_CLI)");
  return merman;
}

// merman's own system-font lookup refuses most fonts (a hard size cap), so files are
// passed in: the viewer's family, then sans and per-script fallbacks (a missing glyph
// is a box). merman refuses more than 64 MiB of font files in all.
const FONT_BUDGET = 64 << 20;
const SCRIPTS = ["zh-cn", "ko", "ar", "he"];
const MAC_FONT_DIRS = [path.join(os.homedir(), "Library/Fonts"), "/Library/Fonts", "/System/Library/Fonts", "/System/Library/Fonts/Supplemental"];
const FALLBACK_FONTS = {
  darwin: ["/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/Hiragino Sans GB.ttc", "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"],
  win32: ["C:\\Windows\\Fonts\\arial.ttf", "C:\\Windows\\Fonts\\msyh.ttc", "C:\\Windows\\Fonts\\malgun.ttf"],
};
const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, "");
// fc-match always answers with something: with `family`, only a font of that family counts.
function fcMatch(pattern, family) {
  const fc = which("fc-match"); if (!fc) return null;
  const r = spawnSync(fc, ["-f", "%{family}\n%{file}", pattern], { encoding: "utf8", timeout: 5000 });
  const [names = "", file] = r.status === 0 ? r.stdout.split("\n") : [];
  if (family && !names.split(",").some(n => norm(n) === norm(family))) return null;
  return file || null;
}
function macFont(family) {
  const want = norm(family), found = [];
  for (const dir of MAC_FONT_DIRS) {
    let names = []; try { names = fs.readdirSync(dir); } catch {}
    for (const n of names) if (/\.(ttf|otf|ttc)$/i.test(n) && norm(n.replace(/\.\w+$/, "")).startsWith(want)) found.push(path.join(dir, n));
  }
  // The upright face: "Family.ttf" or "Family-Regular.ttf" over bold and italic.
  return found.sort((a, b) => rank(a) - rank(b))[0] || null;
  function rank(f) { const rest = norm(path.basename(f).replace(/\.\w+$/, "")).slice(want.length); return rest === "" || rest === "regular" ? 0 : rest.length; }
}
const fontCache = new Map();
function fontFiles(font) {
  const family = (font || "").split(",")[0].trim().replace(/^["']|["']$/g, "");
  if (fontCache.has(family)) return fontCache.get(family);
  const files = [
    family && (fcMatch(family, family) || (process.platform === "darwin" ? macFont(family) : null)),
    fcMatch("sans-serif"), ...SCRIPTS.map(l => fcMatch(`sans-serif:lang=${l}`)),
    ...(FALLBACK_FONTS[process.platform] || []),
  ];
  let total = 0;
  const list = [...new Set(files.filter(f => f && fs.existsSync(f)))].filter(f => {
    const size = fs.statSync(f).size;
    if (total + size > FONT_BUDGET) return false;
    total += size; return true;
  });
  fontCache.set(family, list);
  return list;
}

const RASTER_MAX = 16384, RASTER_PIXELS = 8192 * 8192;
let tmp;
function mermaid(job) {
  const c = job.colors || {}, font = job.font || "sans-serif", scale = job.scale || 2;
  const config = {
    theme: "base",
    fontFamily: font,
    themeVariables: {
      darkMode: true, background: "transparent", fontFamily: font, fontSize: "15px",
      primaryColor: c.surface || "#24283b", primaryTextColor: c.fg || "#c0caf5", primaryBorderColor: c.blue || "#7aa2f7",
      secondaryColor: c.raised || "#2f334d", tertiaryColor: c.bg || "#1a1b26", lineColor: c.dim || "#565f89",
      textColor: c.fg || "#c0caf5", mainBkg: c.surface || "#24283b", nodeBorder: c.blue || "#7aa2f7",
      clusterBkg: c.bg || "#1a1b26", clusterBorder: c.dim || "#565f89", edgeLabelBackground: c.bg || "#1a1b26",
      noteBkgColor: c.raised || "#2f334d", noteTextColor: c.fg || "#c0caf5", noteBorderColor: c.purple || "#bb9af7",
      actorBkg: c.surface || "#24283b", actorBorder: c.blue || "#7aa2f7", actorTextColor: c.fg || "#c0caf5",
      signalColor: c.fg || "#c0caf5", signalTextColor: c.fg || "#c0caf5", labelBoxBkgColor: c.surface || "#24283b",
    },
  };
  tmp ??= fs.mkdtempSync(path.join(os.tmpdir(), "herdr-md-"));
  const cfg = path.join(tmp, "mermaid.json");
  fs.writeFileSync(cfg, JSON.stringify(config));
  const fonts = fontFiles(font);
  const common = ["-q", "-c", cfg,
    // Gantt's "today" line uses the real date, as Mermaid in a browser does.
    "--system-clock", "--system-timezone",
    ...(fonts.length ? ["--font-system", "off", ...fonts.flatMap(f => ["--font-file", f])] : [])];
  runMerman(["render", "-", "-f", "png", "-s", String(scale), "-b", "transparent", "-o", job.out, ...common,
    // The 4096px default would quietly shrink a wide diagram at the zoom overlay's 4x.
    "--raster-max-width", String(RASTER_MAX), "--raster-max-height", String(RASTER_MAX), "--raster-max-pixels", String(RASTER_PIXELS)], job.src);
  const { w, h } = pngSize(fs.readFileSync(job.out));
  // Past the cap the PNG is shrunk to fit, so the size in CSS px comes from the SVG.
  if (Math.max(w, h) >= RASTER_MAX || w * h >= RASTER_PIXELS * 0.99) {
    const svg = runMerman(["render", "-", "-f", "svg", ...common], job.src).stdout;
    const vb = svg.match(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/);
    if (vb) return { w: Math.round(+vb[1]), h: Math.round(+vb[2]) };
  }
  return { w: Math.round(w / scale), h: Math.round(h / scale) };
}
function runMerman(args, src) {
  const r = spawnSync(mermanCli(), args, { input: src, encoding: "utf8", timeout: 30000, maxBuffer: 256 << 20 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || `merman-cli exited ${r.status}`).trim().split("\n")[0]);
  return r;
}

for (const job of jobs) {
  try {
    if (fs.existsSync(job.out) && fs.existsSync(job.out + ".json")) { results.push({ out: job.out, ...JSON.parse(fs.readFileSync(job.out + ".json", "utf8")) }); continue; }
    const size = job.kind === "math" ? await math(job) : await mermaid(job);
    fs.writeFileSync(job.out + ".json", JSON.stringify(size));
    results.push({ out: job.out, ...size });
  } catch (e) {
    results.push({ out: job.out, error: String(e.message || e).split("\n")[0].slice(0, 200) });
  }
}
if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(JSON.stringify(results));
