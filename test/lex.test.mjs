// node test/lex.test.mjs
// The viewer lexes a file in bounded chunks (mods/herdr-md/lex.js). Chunks must
// never cut a block that can hold a blank line, line numbers must be the file's
// own, and the chunked tokens must match lexing the whole file at once.
import assert from "node:assert/strict";
import { marked, boundaries, splitChunks, capSource, prepSource, lexAll, blocks, statementLines, CHUNK, LEX_MAX } from "../mods/herdr-md/lex.js";

let n = 0;
const t = (name, f) => { f(); n++; console.log("ok  ", name); };

// One section of everything that can hold or follow a blank line.
function section(s) {
  return `## Section ${s}: [the spec][spec-${s % 3}] and [site]

A paragraph with **bold**, \`code\`, a [link](https://example.com/${s}) and $x_${s}$ inline math.
It wraps onto a second line.

- tight item one
- tight item two
  - nested item

1. loose ordered one

2. loose ordered two

   continued paragraph inside item two

3. three

| A | B | C |
|---|:-:|--:|
| ${s} | **b** | \`c\` |
| more | cells | here |

\`\`\`js
function f${s}() {

  return ${s};
}
\`\`\`

~~~~
outer fence

~~~
not a closer
~~~

still inside
~~~~

> [!NOTE]
> A callout with **bold**.
>
> Second paragraph of the callout.

> plain quote

$$
a_${s} = b

+ c
$$

$$ e^{i\\pi} + 1 = 0 $$

<!-- a comment

spanning a blank line -->

<pre>
pre block

with a blank line
</pre>

    indented code

    after a blank

Term line
=========

***

`;
}

function fixture(sections = 40) {
  let out = "# Fixture document\n\nIntro text.\n\n";
  for (let s = 0; s < sections; s++) out += section(s);
  out += "[spec-0]: https://example.com/0 \"Zero\"\n[spec-1]: https://example.com/1\n[spec-2]: <https://example.com/2>\n\n[site]: https://example.com\n";
  return out;
}

// The long note shape that broke the preview: ~80 KB of prose, tables and lists.
function longNote() {
  const prose = "Plan for the week: book the $1,200–1,500 option, compare with the **$350–400** one, and check [the site](https://example.com) again. ".repeat(6);
  const table = ["| Option | Price | Where | Active | Notes |", "|---|---|---|---|---|",
    ...Array.from({ length: 6 }, (_, i) => `| **Choice ${i}** | $${1000 + i * 250} | Somewhere, 3 nights | yes | ${prose.slice(0, 160)} |`)].join("\n");
  const out = ["# A long note — draft", ""];
  for (let s = 0; out.join("\n").length < 80000; s++) out.push(`## Section ${s}`, "", prose, "", table, "", "- one item", "- another $50 item", "", prose, "");
  return out.join("\n");
}

const strip = toks => toks.filter(x => x.type !== "space");
const norm = tok => JSON.parse(JSON.stringify(tok, (k, v) => k === "from" || k === "to" ? undefined : k === "raw" && typeof v === "string" ? v.replace(/\s+$/, "") : v));

function sameAsWhole(text, size) {
  const whole = marked.lexer(text), chunked = lexAll(text, size);
  assert.ok(chunked.chunks > 1, "the text was split");
  const a = strip(whole), b = strip(chunked.tokens);
  assert.equal(b.length, a.length, "same number of blocks");
  a.forEach((tok, i) => assert.deepEqual(norm(b[i]), norm(tok), `block ${i} (${tok.type}) differs`));
  const wb = blocks(text, whole);
  assert.deepEqual(chunked.blocks.map(x => [x.type, x.from, x.to]), wb.map(x => [x.type, x.from, x.to]), "same line numbers");
  return chunked;
}

t("chunks join back to the text and start where they say", () => {
  const text = fixture();
  const chunks = splitChunks(text, 500);
  assert.ok(chunks.length > 20, `${chunks.length} chunks`);
  assert.equal(chunks.map(c => c.text).join(""), text);
  const lines = text.split("\n");
  for (const c of chunks) {
    assert.equal(text.slice(0, c.start).split("\n").length, c.line);
    assert.ok(c.text.startsWith(lines[c.line - 1]));
  }
});

t("no boundary inside a fence, math, comment or <pre>, or before an indented or list line", () => {
  const text = fixture(6), lines = text.split("\n");
  // Lines inside multi-line constructs, found independently by scanning the fixture.
  const banned = new Set();
  const mark = (open, close) => { for (let i = 0; i < lines.length; i++) if (open.test(lines[i])) { let j = i + 1; while (j < lines.length && !close.test(lines[j])) banned.add(++j); i = j; } };
  mark(/^```js$/, /^```$/); mark(/^~~~~$/, /^~~~~$/); mark(/^\$\$$/, /^\$\$$/); mark(/^<!--/, /-->$/); mark(/^<pre>$/, /^<\/pre>$/);
  let seen = 0;
  for (const [at, line] of boundaries(text)) {
    seen++;
    assert.ok(!banned.has(line), `boundary inside a block at line ${line}: ${lines[line - 1]}`);
    assert.equal(lines[line - 2].trim(), "", "after a blank line");
    assert.match(lines[line - 1], /^\S/);
    assert.doesNotMatch(lines[line - 1], /^(?:[-*+]|\d+[.)])(?:\s|$)/);
    assert.equal(text.slice(0, at).split("\n").length, line);
  }
  assert.ok(seen > 50, `${seen} boundaries`);
});

t("chunked tokens and line numbers match whole-file lexing (headings, lists, tables, fences, callouts, math, refs)", () => {
  const text = fixture();
  for (const size of [1, 300, 2000, CHUNK]) sameAsWhole(text, size);
  const { tokens } = lexAll(text, 300);
  const links = [];
  marked.walkTokens(tokens, x => { if (x.type === "link") links.push(x.href); });
  assert.ok(links.includes("https://example.com/2") && links.includes("https://example.com"), "references defined at the end resolve in every chunk");
  assert.ok(strip(tokens).some(x => x.type === "math" && x.text.includes("+ c")), "multi-line math kept whole");
});

t("line numbers point at each block's own source line", () => {
  const text = fixture(10), lines = text.split("\n");
  for (const b of lexAll(text, 300).blocks) {
    const first = b.raw.split("\n").find(l => l.trim()).trim();
    assert.ok(lines[b.from - 1].includes(first.slice(0, 20)) || lines.slice(b.from - 1, b.to).join("\n").includes(first.slice(0, 20)), `line ${b.from}: ${first}`);
  }
});

t("the long note: bounded chunks, same blocks as whole-file lexing", () => {
  const text = longNote();
  assert.ok(text.length > 75000);
  const chunks = splitChunks(text);
  assert.ok(chunks.length >= 15, `${chunks.length} chunks`);
  // Every chunk is small (a chunk only runs past CHUNK to the next boundary).
  for (const c of chunks) assert.ok(c.text.length < CHUNK * 2, `chunk of ${c.text.length}`);
  sameAsWhole(text, CHUNK);
});

t("one block with no boundary stays one chunk (an unclosed fence)", () => {
  const text = "# t\n\n```\n" + "code\n\n".repeat(3000);
  assert.equal(splitChunks(text, 100).length, 1);
  assert.equal([...boundaries(text)].length, 1, "only before the fence");
});

t("an unclosed $$ or <!-- doesn't stop splitting", () => {
  const text = ("Costs $$ a lot\n\nNext para\n\n<!-- open\n\nText\n\n").repeat(200);
  assert.ok(splitChunks(text, 200).length > 20);
});

t("capSource: small files whole, huge ones cut at a boundary with line counts", () => {
  assert.deepEqual(capSource("# a\n\nb\n"), { text: "# a\n\nb\n", cut: false, lines: 4, total: 4 });
  const text = fixture(400);
  assert.ok(text.length > 300000);
  const c = capSource(text, 100000);
  assert.equal(c.cut, true);
  assert.ok(c.text.length <= 100000 && c.text.length > 50000);
  assert.ok([...boundaries(text)].some(([at]) => at === c.text.length), "cut at a boundary");
  assert.equal(c.total, text.replace(/\n+$/, "").split("\n").length);
  assert.equal(c.lines, c.text.replace(/\n+$/, "").split("\n").length);
  assert.ok(LEX_MAX >= 500000 && LEX_MAX < 1048576, "under what Herdr reads whole");
});

t("a table is one block per row: the header with its |---| line, then each row on its own line", () => {
  const text = "# T\n\n| a | b \\| c |\n|:--|--:|\n| 1 | 2 |\n| 3 | `x|y` |\n\npara\n";
  const bs = lexAll(text).blocks;
  assert.deepEqual(bs.map(b => [b.type, b.r, b.from, b.to, b.first, b.last]), [
    ["heading", undefined, 1, 1, undefined, undefined],
    ["trow", -1, 3, 4, true, false],
    ["trow", 0, 5, 5, false, false],
    ["trow", 1, 6, 6, false, true],
    ["paragraph", undefined, 8, 8, undefined, undefined]]);
  assert.ok(bs[1].table === bs[3].table, "rows share the table token");
  // An empty header isn't shown, so it isn't a stop.
  const noHead = lexAll("|  |  |\n|--|--|\n| 1 | 2 |\n").blocks;
  assert.deepEqual(noHead.map(b => [b.type, b.r, b.from, b.first, b.last]), [["trow", 0, 3, true, true]]);
});

t("a paragraph of statement lines is one block per source line", () => {
  const long = "x ".repeat(80).trim();
  const text = `### DW\nPREMISE:  ${long}\nEVIDENCE: short\nTRACE:    ${long} more\nVERDICT:  PASS\n\n### Next\n`;
  const bs = lexAll(text).blocks;
  assert.deepEqual(bs.map(b => [b.type, b.from, b.to, b.first, b.last]), [
    ["heading", 1, 1, undefined, undefined],
    ["pline", 2, 2, true, false], ["pline", 3, 3, false, false], ["pline", 4, 4, false, false], ["pline", 5, 5, false, true],
    ["heading", 7, 7, undefined, undefined]]);
  assert.ok(bs[1].para === bs[4].para && bs[1].para.type === "paragraph", "lines share the paragraph token");
  assert.equal(bs[4].text, "VERDICT:  PASS");
  // Hard breaks, and lines too short to have been wrapped.
  const types = src => lexAll(src).blocks.map(b => b.type);
  assert.deepEqual(types("`select(opts)` \\\nSelect the entry under the cursor\n"), ["pline", "pline"]);
  assert.equal(lexAll("one \\\ntwo\n").blocks[0].text, "one");
  assert.deepEqual(types("**Version:** 1.0\n**Date:** 2025-11-10\n"), ["pline", "pline"]);
});

t("hard-wrapped prose stays one paragraph, however ragged", () => {
  const whole = src => assert.deepEqual(lexAll(src).blocks.map(b => b.type), ["paragraph"], src);
  whole("Community leaders are responsible for clarifying and enforcing our standards of\nacceptable behavior and will take appropriate and fair corrective action in\nresponse to any behavior that they deem inappropriate, threatening, offensive,\nor harmful.\n");
  whole("As part of the `core` refactor, `openai/uploads` was moved to `openai/core/uploads`\nand the following exports were removed, as they were not intended to be a part of the public API:\n");
  // Edited after wrapping: short lines, but they pick up mid-sentence.
  whole("A general-purpose method for ANY media (video first; also audio, images and text) that is both\nlossy and lossless. Content-specific\nwins are interesting but don't count as general: report results across a diverse set of clips\nand say which content a gain comes from.\n");
  // One over-long line (a URL, a path) doesn't make wrapped prose a list.
  whole(`reads stay proportional to the file however many Cluster-looking bytes a forged file holds, see\n${"`codec/tests/mkv.rs`: " + "y ".repeat(90)}and\nthe rest of the sentence carries on here until it ends.\n`);
});

t("a paragraph whose lines can't stand alone stays whole", () => {
  const whole = src => assert.deepEqual(lexAll(src).blocks.map(b => b.type), ["paragraph"], src);
  whole("**Status:** ok\n![shot](a.png)\n");               // an image (zoom, video, only-images)
  whole("**bold starts\nand ends** here\n");                 // markup across the break
  whole("Cost: $a +\nb$ dollars\n");                         // inline math across the break
  whole("Name: x\n:label:`fig_x`\n");                        // a d2l label
  whole("Count: 1\n2. would be a list alone\n");
  assert.equal(statementLines(["just one word", "another"]), true);
});

t("$$ mid-sentence is inline math and never pairs with a later block's opener", () => {
  const types = src => marked.lexer(src).filter(x => x.type !== "space").map(x => x.type);
  const doc = "The parameters $$(v_0, \\theta)$$ are fit\nfrom quotes.\n\n$$\na = b\n$$\n\nText.\n\n$$\nc = d\n$$\n";
  assert.deepEqual(types(doc), ["paragraph", "math", "paragraph", "math"]);
  assert.deepEqual(marked.lexer(doc).filter(x => x.type === "math").map(x => x.text), ["a = b", "c = d"]);
  // A wrapped line can start with inline $$…$$ followed by more text.
  assert.deepEqual(types("Fit\n$$(v_0)$$ from quotes.\n\n$$\na = b\n$$\n"), ["paragraph", "math"]);
  assert.deepEqual(types("$$ e^{i\\pi} + 1 = 0 $$\n"), ["math"]);
  // Chunks agree with the whole-file lex around inline $$.
  const big = Array.from({ length: 40 }, (_, i) => `Para ${i} with $$x_${i}$$ inline.\n\n$$\ny_${i} = 1\n$$\n`).join("\n");
  const chunked = lexAll(big, 200);
  assert.ok(chunked.chunks > 1);
  assert.equal(chunked.blocks.filter(b => b.type === "math").length, 40);
});

t("a footnote definition is one block with its indented continuation", () => {
  const src = "Cites [^1] and [^b].\n\n[^1]: Schadner (2024). [Direct fit](https://doi.org/x).\n    Journal 31(3).\n\n    Same note.\n\n[^b]: Heston (1993).\n\nAfter.\n";
  const notes = marked.lexer(src).filter(x => x.type === "footnote");
  assert.deepEqual(notes.map(x => [x.id, x.text]), [["1", "Schadner (2024). [Direct fit](https://doi.org/x).\nJournal 31(3).\n\nSame note."], ["b", "Heston (1993)."]]);
  assert.deepEqual(lexAll(src).blocks.map(b => b.type), ["paragraph", "footnote", "footnote", "paragraph"]);
  const big = Array.from({ length: 40 }, (_, i) => `Para ${i} [^${i}].\n\n[^${i}]: Note ${i}\n    continued.\n`).join("\n");
  assert.equal(lexAll(big, 200).blocks.filter(b => b.type === "footnote").length, 40);
});

t("a $$ formula wrapped across lines stays inline and leaves the next block alone", () => {
  const doc = "Fit\n$$(v_0,\n\\theta)$$ are fit.\n\nMore text.\n\n$$\na=b\n$$\n";
  const toks = marked.lexer(doc).filter(x => x.type !== "space");
  assert.deepEqual(toks.map(x => x.type), ["paragraph", "paragraph", "math"]);
  assert.equal(toks[2].text, "a=b");
  const big = Array.from({ length: 40 }, (_, i) => `Fit\n$$(v_${i},\n\\theta)$$ fit.\n\n$$\ny_${i} = 1\n$$\n`).join("\n");
  assert.equal(lexAll(big, 200).blocks.filter(b => b.type === "math").length, 40);
});

t("front matter becomes a yaml code block and keeps every line number", () => {
  const doc = "---\ntitle: Notes\ndate: 2026-12-14\n---\n\n# Heading\n\nText.\n";
  const src = prepSource(doc);
  assert.equal(src.split("\n").length, doc.split("\n").length);
  const bs = lexAll(src).blocks;
  assert.deepEqual(bs.map(b => b.type), ["code", "heading", "paragraph"]);
  assert.equal(bs[1].from, 6);
});

t("front matter closed with ... or left empty is still a yaml block; a later --- is untouched", () => {
  assert.equal(prepSource("---\na: 1\n...\nText\n"), "```yaml\na: 1\n```\nText\n");
  assert.equal(prepSource("---\n---\nText\n"), "```yaml\n```\nText\n");
  const rule = "Text\n\n---\n\nMore\n";
  assert.equal(prepSource(rule), rule);
});

t("CRLF and CR line endings give the same blocks and line numbers as LF", () => {
  const lf = "# One\n\nPara.\n\n## Two\n\n- item\n";
  const want = lexAll(prepSource(lf)).blocks.map(b => [b.type, b.from]);
  assert.deepEqual(lexAll(prepSource(lf.replace(/\n/g, "\r\n"))).blocks.map(b => [b.type, b.from]), want);
  assert.deepEqual(lexAll(prepSource(lf.replace(/\n/g, "\r"))).blocks.map(b => [b.type, b.from]), want);
});

console.log(`${n} passed`);
