// s55: census of three Markdown syntaxes the chunker does not support.
// usage: node census.mjs [--hits] > census.out.txt     (read only; walks, never writes)
import fs from 'node:fs';
import path from 'node:path';

const T = '/Users/spikedpunchvictim/.claude/jobs/ce306a60/tmp';
const R = '/Users/spikedpunchvictim/projects/mast';
const ARCH = '/Users/spikedpunchvictim/projects/grizzly/grizzly-exp/arch';
const ROOTS = [
  [`${T}/vscode-ref`, 'vscode'], [`${T}/n8n-ref`, 'n8n'], [`${T}/nest-ref`, 'nest'],
  [`${T}/directus-ref`, 'directus'], [R, 'mast'], [ARCH, 'arch'],
];
const show = (p) => p.startsWith(ARCH) ? '$ARCH' + p.slice(ARCH.length)
  : p.startsWith(T) ? '$T' + p.slice(T.length) : p.startsWith(R) ? '$R' + p.slice(R.length) : p;
const SHOW_HITS = process.argv.includes('--hits');

// Fence rules copied from eval-suite/markdown-boundaries-lib.mjs (fenceOf, closes; its
// referenceHeadingLines does not export them), LENIENT: an opener nothing below closes is text.
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
function fenceOf(line) {
  const m = FENCE.exec(line);
  if (!m) return null;
  if (m[1][0] === '`' && m[2].includes('`')) return null;
  return { marker: m[1], info: m[2] };
}
const closes = (f, o) => f.marker[0] === o.marker[0] && f.marker.length >= o.marker.length && f.info.trim() === '';

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') yield* walk(path.join(dir, e.name)); }
    else if (e.isFile() && e.name.endsWith('.md')) yield path.join(dir, e.name);
  }
}

const UNDER = /^ {0,3}(=+|-+)[ \t]*$/;
const ATX = /^ {0,3}#{1,6}(\s|$)/;
const LIST = /^ {0,3}([-*+]|\d{1,9}[.)])(\s|$)/;
const QUOTE = /^ {0,3}>/;
const THEMATIC = /^ {0,3}([-*_])( *\1){2,} *$/;
const HTML = /^ {0,3}</;
const INDENTED = /^( {4}|\t)/;
const isBlank = (l) => l.trim() === '';
const isTable = (l) => l.includes('|');

function analyse(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const r = { setext: [], excluded: {}, toml: null, dots: null };
  let start = 0;
  if (lines[0] === '+++') {
    const end = lines.indexOf('+++', 1);
    if (end > 0) { start = end + 1; r.toml = { hash: lines.slice(1, end).filter((l) => l.startsWith('#')).length }; }
  } else if (lines[0] === '---') {
    let end = -1, kind = '';
    for (let i = 1; i < lines.length; i++) { if (lines[i] === '---') { end = i; kind = '---'; break; } if (lines[i] === '...') { end = i; kind = '...'; break; } }
    if (end > 0) {
      start = end + 1;
      if (kind === '...') r.dots = { hash: lines.slice(1, end).filter((l) => l.startsWith('#')).length };
    }
  }
  const inFence = new Array(lines.length).fill(false);
  let opener = null;
  for (let i = start; i < lines.length; i++) {
    const fence = fenceOf(lines[i]);
    if (opener) { inFence[i] = true; if (fence && closes(fence, opener)) opener = null; continue; }
    if (fence && lines.slice(i + 1).some((l) => { const c = fenceOf(l); return c !== null && closes(c, fence); })) { opener = fence; inFence[i] = true; }
  }
  const ex = (why) => { r.excluded[why] = (r.excluded[why] ?? 0) + 1; };
  for (let i = start + 1; i < lines.length; i++) {
    const m = UNDER.exec(lines[i]);
    if (!m) continue;
    if (inFence[i]) { ex('inside fence'); continue; }
    const prev = lines[i - 1];
    if (i - 1 < start) continue;
    if (isBlank(prev)) { ex('after blank'); continue; }
    if (inFence[i - 1]) { ex('after fence'); continue; }
    if (UNDER.test(prev) && /^ {0,3}-/.test(prev) && m[1][0] === '-') { ex('after underline-like'); continue; }
    // walk back to the nearest line that starts a non-paragraph construct within this block
    let j = i - 1, why = null;
    for (; j >= start && !isBlank(lines[j]) && !inFence[j]; j--) {
      const l = lines[j];
      if (ATX.test(l)) why = 'ATX heading'; else if (THEMATIC.test(l)) why = 'thematic break';
      else if (LIST.test(l)) why = 'list item'; else if (QUOTE.test(l)) why = 'blockquote';
      else if (isTable(l)) why = 'table row'; else if (HTML.test(l)) why = 'html'; else if (INDENTED.test(l) && j === i - 1 && (j === start || isBlank(lines[j - 1]))) why = 'indented code';
      if (why) break;
    }
    if (why === 'ATX heading' || why === 'thematic break') {
      if (j === i - 1) { ex(why === 'ATX heading' ? 'after ATX heading' : 'after thematic break'); continue; }
      // the paragraph begins after j: a real candidate
    } else if (why) { ex(j === i - 1 ? 'after ' + why : 'continuation of ' + why); continue; }
    if (m[1][0] === '-' && m[1].length === 1 && LIST.test(lines[i])) { ex('lone - (list marker)'); continue; }
    r.setext.push({ line: i + 1, level: m[1][0] === '=' ? 1 : 2, len: m[1].length, text: prev });
  }
  return r;
}

const out = [];
const P = (s = '') => out.push(s);
const tot = { files: 0, a1: 0, a2: 0, aF: 0, bF: 0, bH: 0, cF: 0, cH: 0, cHF: 0, bHF: 0 };
const rows = [], examples = [], tomlFiles = [], dotsFiles = [], excl = {}, short = { n: 0 };
const allHits = [];
for (const [root, label] of ROOTS) {
  const c = { files: 0, a1: 0, a2: 0, aF: 0, bF: 0, bHF: 0, cF: 0, cHF: 0 };
  const ex = [];
  for (const f of walk(root)) {
    c.files++;
    const r = analyse(fs.readFileSync(f, 'utf8'));
    for (const k of Object.keys(r.excluded)) excl[k] = (excl[k] ?? 0) + r.excluded[k];
    if (r.setext.length) {
      c.aF++;
      for (const s of r.setext) {
        if (s.level === 1) c.a1++; else c.a2++;
        if (s.level === 2 && s.len < 3) short.n++;
        allHits.push(`${show(f)}:${s.line}`);
        if (ex.length < 5) ex.push(`${show(f)}:${s.line}  L${s.level} ${JSON.stringify(s.text.slice(0, 60))}`);
      }
    }
    if (r.toml) { c.bF++; if (r.toml.hash) c.bHF++; tomlFiles.push(`${show(f)}  hash-lines=${r.toml.hash}`); }
    if (r.dots) { c.cF++; if (r.dots.hash) c.cHF++; dotsFiles.push(`${show(f)}  hash-lines=${r.dots.hash}`); }
  }
  rows.push([label, c]); examples.push([label, ex]);
  for (const k of Object.keys(c)) tot[k] = (tot[k] ?? 0) + c[k];
}
P('s55 census (read only; symlinks not followed; skips node_modules and .git; *.md)');
P('MEASURED. Setext rule: CommonMark underline (=+ or -+, <=3 spaces indent, trailing ws) directly under a');
P('paragraph line; outside fences (lenient closer rule, as eval-suite) and outside leading front matter');
P('(--- to next ---/..., or +++ to next +++).');
P();
P('root      files | a:files  L1(===)  L2(---) | b(+++):files  with-# | c(...):files  with-#');
for (const [l, c] of rows) P(`${l.padEnd(9)} ${String(c.files).padStart(5)} | ${String(c.aF).padStart(7)} ${String(c.a1).padStart(8)} ${String(c.a2).padStart(7)} | ${String(c.bF).padStart(12)} ${String(c.bHF).padStart(7)} | ${String(c.cF).padStart(12)} ${String(c.cHF).padStart(7)}`);
P(`${'TOTAL'.padEnd(9)} ${String(tot.files).padStart(5)} | ${String(tot.aF).padStart(7)} ${String(tot.a1).padStart(8)} ${String(tot.a2).padStart(7)} | ${String(tot.bF).padStart(12)} ${String(tot.bHF).padStart(7)} | ${String(tot.cF).padStart(12)} ${String(tot.cHF).padStart(7)}`);
P(`(a) L2 underlines of 1-2 dashes counted among L2: ${short.n}`);
P();
P('(a) examples, up to 5 per root');
for (const [l, ex] of examples) { P(` ${l}:`); if (!ex.length) P('   (none)'); for (const e of ex) P('   ' + e); }
P();
P('(a) candidate underlines rejected by the rule, by reason (all roots)');
for (const [k, v] of Object.entries(excl).sort((a, b) => b[1] - a[1])) P(`   ${String(v).padStart(7)}  ${k}`);
P();
P(`(b) TOML front matter files (${tomlFiles.length})`); for (const f of tomlFiles) P('   ' + f);
P(`(c) YAML closed by "..." files (${dotsFiles.length})`); for (const f of dotsFiles) P('   ' + f);
if (SHOW_HITS) { P(); P('ALL (a) HITS'); for (const h of allHits) P('   ' + h); }
process.stdout.write(out.join('\n') + '\n');
