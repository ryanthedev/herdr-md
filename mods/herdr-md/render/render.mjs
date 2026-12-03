// Batch renderer for the md viewer: TeX -> SVG (MathJax, no browser) and
// Mermaid -> SVG (merman-cli, a native Mermaid renderer; no browser).
//   node render.mjs jobs.json | '<jobs JSON>'   ->  prints [{ out, w, h, error? }] (w/h in CSS px)
// jobs: [{ kind: "math" | "mermaid", src, out, color?, colors?, font?, exPx?, inline?, scale? }]
// scale: Mermaid's pixel density (default 2; the zoom overlay asks for 4).
// Outputs are named by content hash: one is reused while `out` and its `out.json`
// sidecar ({ w, h, v }) exist and v matches the renderer (see RENDERER below).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// The mod passes a path to a jobs file: Herdr's exec() won't start a program given
// an argument of about 1 KB or more. Inline JSON still works for running it by hand.
const arg = process.argv[2] ?? "[]";
const jobs = JSON.parse(arg.trimStart().startsWith("[") ? arg : fs.readFileSync(arg, "utf8"));
const results = [];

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
const EXE = process.platform === "win32" ? ".exe" : "";   // Windows is untested
const SEARCH = [...(process.env.PATH || "").split(path.delimiter), path.join(os.homedir(), ".cargo", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
function which(name) {
  return SEARCH.map(d => d && path.join(d, name + EXE)).find(p => p && fs.existsSync(p));
}
let merman;
function mermanCli() {
  const env = process.env.MERMAN_CLI;
  merman ??= env && fs.existsSync(env) ? env : which("merman-cli");
  if (!merman) throw new Error("Mermaid needs merman-cli: cargo install merman-cli, or a release from github.com/Latias94/merman (or set MERMAN_CLI)");
  return merman;
}

// merman measures labels with font files passed in (its own system-font lookup refuses
// most fonts, and it takes 64 MiB of them at most): the viewer's family, then sans and
// per-script fallbacks. The SVG names the same families, so Herdr draws what merman
// measured; glyphs neither has fall back to the system's fonts when drawn.
const FONT_BUDGET = 64 << 20;
const SCRIPTS = ["zh-cn", "ko", "ar", "he"];
const MAC_FONT_DIRS = [path.join(os.homedir(), "Library/Fonts"), "/Library/Fonts", "/System/Library/Fonts", "/System/Library/Fonts/Supplemental"];
// [family, file], sans first. Arial Unicode covers CJK, kana, Hangul, Arabic and Hebrew.
const FALLBACK_FONTS = {
  darwin: [["Helvetica", "/System/Library/Fonts/Helvetica.ttc"], ["Arial Unicode MS", "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"]],
  win32: [["Arial", "C:\\Windows\\Fonts\\arial.ttf"], ["Microsoft YaHei", "C:\\Windows\\Fonts\\msyh.ttc"], ["Malgun Gothic", "C:\\Windows\\Fonts\\malgun.ttf"]],
};
const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, "");
// [family, file]. fc-match always answers with something: with `want`, only that family counts.
function fcMatch(pattern, want) {
  const fc = which("fc-match"); if (!fc) return null;
  const r = spawnSync(fc, ["-f", "%{family}\n%{file}", pattern], { encoding: "utf8", timeout: 5000 });
  const [names = "", file] = r.status === 0 ? r.stdout.split("\n") : [];
  if (!file || (want && !names.split(",").some(n => norm(n) === norm(want)))) return null;
  return [want || names.split(",")[0], file];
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
// { files, css }: the font files for merman and the CSS family list naming them.
// Platform fallbacks go before per-script ones, which only fill what budget is left.
function fonts(font) {
  const family = (font || "").split(",")[0].trim().replace(/^["']|["']$/g, "");
  if (fontCache.has(family)) return fontCache.get(family);
  const mac = process.platform === "darwin" && family && macFont(family);
  const fallback = FALLBACK_FONTS[process.platform] || [];
  const all = [
    family && (fcMatch(family, family) || (mac ? [family, mac] : null)),
    fcMatch("sans-serif"), ...fallback, ...SCRIPTS.map(l => fcMatch(`sans-serif:lang=${l}`)),
  ].filter(f => f && fs.existsSync(f[1]));
  let total = 0;
  const seen = new Set(), picked = all.filter(([, file]) => {
    if (seen.has(file)) return false;
    seen.add(file);
    const size = fs.statSync(file).size;
    if (total + size > FONT_BUDGET) return false;
    total += size; return true;
  });
  const css = [...new Set(picked.map(f => f[0]))].map(n => `'${n.replace(/'/g, "")}'`).concat("sans-serif").join(", ");
  const got = { files: picked.map(f => f[1]), css };
  fontCache.set(family, got);
  return got;
}

// The root's width and height size the image: at the default density it's the CSS
// size, and the zoom overlay's 4x gets twice the pixels, capped well inside a GPU texture.
const BASE_SCALE = 2, SVG_MAX = 8192;
let tmp;
function mermaid(job) {
  const c = job.colors || {}, scale = job.scale || BASE_SCALE, f = fonts(job.font);
  const config = {
    theme: "base",
    fontFamily: f.css,
    themeVariables: {
      darkMode: true, background: "transparent", fontFamily: f.css, fontSize: "15px",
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
  const part = `${job.out}.${process.pid}.part.svg`;   // merman picks the format by extension
  runMerman(["render", "-", "-q", "-f", "svg", "--svg-pipeline", "resvg-safe", "-b", "transparent", "-c", cfg, "-o", part,
    // Gantt's "today" line uses the real date, as Mermaid in a browser does.
    "--system-clock", "--system-timezone",
    ...(f.files.length ? ["--font-system", "off", ...f.files.flatMap(x => ["--font-file", x])] : [])], job.src);
  let svg = fs.readFileSync(part, "utf8");
  fs.rmSync(part, { force: true });
  const vb = svg.match(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/);
  if (!vb) throw new Error("merman-cli wrote an SVG without a viewBox");
  const w = +vb[1], h = +vb[2], k = Math.min(scale / BASE_SCALE, SVG_MAX / Math.max(w, h));
  // merman sizes the root to its container (width="100%"); an image needs pixels.
  svg = svg.replace(/<svg\b[^>]*>/, tag => tag.replace(/\s(width|height)="[^"]*"/g, "")
    .replace("<svg", `<svg width="${Math.round(w * k)}" height="${Math.round(h * k)}"`))
    // A diagram's own %%{init}%% fontFamily overrides ours, but merman can only measure
    // with the files it was given: name those, so what's drawn matches what was measured.
    // <style> quotes names with a raw ": an unmatched leftover makes the value invalid,
    // and a tspan it reaches falls back to serif instead of inheriting.
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, css => css.replace(/font-family:(?:"[^"]*"|[^;"}<])*/g, `font-family:${f.css}`))
    .replace(/font-family:(?:&quot;|&#39;|[^;"}<])*/g, `font-family:${f.css}`)
    .replace(/font-family="[^"]*"/g, `font-family="${f.css}"`);
  writeAtomic(job.out, svg);
  return { w: Math.round(w), h: Math.round(h) };
}
// Another viewer may render the same figure at once: never let it read a half-written file.
function writeAtomic(file, text) {
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, text);
  fs.renameSync(part, file);
}
// Bump when this file changes how diagrams look; a new merman-cli version also redoes them.
const RENDERER = "svg-1";
let stampCache;
function mermanStamp() {
  stampCache ??= `${RENDERER} ${runMerman(["--version"], "").stdout.trim().split("\n")[0]}`;
  return stampCache;
}
function runMerman(args, src) {
  const r = spawnSync(mermanCli(), args, { input: src, encoding: "utf8", timeout: 30000, maxBuffer: 256 << 20 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || `merman-cli exited ${r.status}`).trim().split("\n")[0]);
  return r;
}

for (const job of jobs) {
  try {
    // Math has no stamp: undefined on both sides, as JSON drops it.
    const stamp = job.kind === "mermaid" ? mermanStamp() : undefined;
    if (fs.existsSync(job.out) && fs.existsSync(job.out + ".json")) {
      const meta = JSON.parse(fs.readFileSync(job.out + ".json", "utf8"));
      if (meta.v === stamp) { results.push({ out: job.out, w: meta.w, h: meta.h }); continue; }
    }
    const size = job.kind === "math" ? await math(job) : await mermaid(job);
    writeAtomic(job.out + ".json", JSON.stringify({ ...size, v: stamp }));
    results.push({ out: job.out, ...size });
  } catch (e) {
    results.push({ out: job.out, error: String(e.message || e).split("\n")[0].slice(0, 200) });
  }
}
if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(JSON.stringify(results));
