import { test } from "node:test";
import assert from "node:assert/strict";
import { pieces, mathFile, macros, texLine, texDefs, texBatch, ratexResults, displayMath, inlineMath, mermaidSvg, fontCss } from "../mods/herdr-md/figure.js";

test("texLine joins lines, drops comments and \\require, keeps \\%", () => {
  assert.deepEqual(texLine("a % note\n+ b \\% c\n\\require{cancel}d"), ["a + b \\% c d", null]);
  assert.deepEqual(texLine("% only a comment"), [null, "empty formula"]);
  assert.equal(texLine("#1")[0], null);
});

test("macros rewrites definitions as \\gdef and returns them", () => {
  assert.deepEqual(macros("\\newcommand{\\R}{\\mathbb{R}} \\R^n"), { line: "\\gdef\\R{\\mathbb{R}} \\R^n", defs: ["\\gdef\\R{\\mathbb{R}}"] });
  assert.deepEqual(macros("\\renewcommand\\f[2]{#1^{#2}}").defs, ["\\gdef\\f#1#2{#1^{#2}}"]);
  assert.deepEqual(macros("\\def\\x#1{{#1}}\\x a").defs, ["\\gdef\\x#1{{#1}}"]);
  assert.deepEqual(macros("\\DeclareMathOperator*{\\amax}{arg\\,max}").defs, ["\\gdef\\amax{\\operatorname*{arg\\,max}}"]);
  // An optional argument has no \gdef form: left alone.
  assert.deepEqual(macros("\\newcommand{\\a}[2][x]{#1+#2}"), { line: "\\newcommand{\\a}[2][x]{#1+#2}", defs: [] });
  assert.deepEqual(macros("\\default + \\defined").defs, []);
});

test("ratexResults maps OK/ERR lines to SVGs by index", () => {
  const out = "<svg a></svg>\n<svg b></svg>\n";
  const err = "OK     1 x\nERR    2 \\frac{ — Parse error: ParseError at position 6: end of input\nOK     3 y\n\nProcessed 3";
  assert.deepEqual(ratexResults(out, err, 4), [{ svg: "<svg a></svg>" }, { error: "Parse error: end of input" }, { svg: "<svg b></svg>" }, { error: "render-svg gave no result" }]);
});

const svg = (w, h) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}pt" height="${h}pt"><path/></svg>`;

test("displayMath sizes by em", () => {
  const r = displayMath(svg(80, 40), 40, 20);
  assert.deepEqual([r.w, r.h], [40, 20]);
  assert.match(r.svg, /^<svg width="40" height="20" xmlns/);
});

test("inlineMath pads so the baseline sits on the text's", () => {
  // 20px tall, 5px of it below the baseline; the line centres images 6px above it.
  // The middle must sit 15 - 6 = 9px below the top, so 2px go on top: 22px, viewBox -4.
  const r = inlineMath(svg(40, 40), 40, 20, 10, 6);
  assert.equal(r.h, 22);
  assert.match(r.svg, /viewBox="0 -4 40 44"/);
});

test("mermaidSvg sizes the root and names the measured fonts everywhere", () => {
  const css = fontCss([["Helvetica", "/h.ttc"], ["Helvetica", "/h2.ttc"], ["O'Font", "/o.ttf"]]);
  assert.equal(css, "'Helvetica', 'OFont', sans-serif");
  const src = `<svg id="m" width="100%" viewBox="4 4 200 100"><style>#m text.actor>tspan{font-family:"Verdana", sans-serif;fill:red}</style>`
    + `<text style="font-family:&quot;Verdana&quot;;x:1" font-family="Verdana">a</text></svg>`;
  const r = mermaidSvg(src, css, 4);
  assert.deepEqual([r.w, r.h], [200, 100]);
  assert.match(r.svg, /^<svg width="400" height="200" id="m"/);
  assert.equal(r.svg.match(/font-family[:=]"?([^;"}]*)/g).length, 3);
  assert.ok(!/Verdana/.test(r.svg));
  assert.throws(() => mermaidSvg("<svg></svg>", css), /viewBox/);
});

test("texBatch carries only accepted definitions to later formulas", () => {
  const srcs = ["\\newcommand{\\R}{\\mathbb{R}} \\R", "\\def\\bad#2{x} y", "\\R + 1", "% nothing"];
  assert.deepEqual(texDefs(srcs), ["\\gdef\\R{\\mathbb{R}}", "\\gdef\\bad#2{x}"]);
  const ok = d => !d.includes("bad");
  assert.deepEqual(texBatch(srcs, ok), [
    { line: "\\gdef\\R{\\mathbb{R}} \\R", prefix: "" },
    { line: "\\gdef\\bad#2{x} y", prefix: "" },
    { line: "\\gdef\\R{\\mathbb{R}}\\R + 1", prefix: "\\gdef\\R{\\mathbb{R}}" },
    { error: "empty formula" },
  ]);
});

test("texLine: a comment after \\\\ is still a comment", () => {
  assert.deepEqual(texLine("a \\\\% row note\nb"), ["a \\\\ b", null]);
});

test("mermaidSvg leaves label text alone", () => {
  const r = mermaidSvg(`<svg viewBox="0 0 10 10"><text style="font-family:Verdana">set font-family: x</text></svg>`, "'A', sans-serif");
  assert.match(r.svg, /style="font-family:'A', sans-serif">set font-family: x</);
});

test("texBatch carries only the definitions a formula uses, through other macros too", () => {
  const ok = () => true;
  const [, b, c, d] = texBatch(["\\def\\a{1}\\def\\ab{\\a+2}\\def\\c{3}", "\\ab", "E = mc^2", "\\c\\c"], ok);
  assert.equal(b.prefix, "\\gdef\\a{1}\\gdef\\ab{\\a+2}");
  assert.equal(c.prefix, "");
  assert.equal(d.prefix, "\\gdef\\c{3}");
});

test("mathFile names a formula with carried macros by them", () => {
  assert.equal(mathFile("/r/ab12.svg", ""), "/r/ab12.svg");
  assert.match(mathFile("/r/ab12.svg", "\\gdef\\V{v}"), /^\/r\/ab12-[0-9a-f]+\.svg$/);
  assert.notEqual(mathFile("/r/ab12.svg", "\\gdef\\V{v}"), mathFile("/r/ab12.svg", "\\gdef\\V{w}"));
});

test("pieces splits text without breaking a surrogate pair", () => {
  assert.deepEqual(pieces("abcdef", 4), ["abcd", "ef"]);
  assert.deepEqual(pieces("ab😀cd", 3), ["ab", "😀c", "d"]);
  assert.equal(pieces("x".repeat(10), 4).join(""), "x".repeat(10));
});
