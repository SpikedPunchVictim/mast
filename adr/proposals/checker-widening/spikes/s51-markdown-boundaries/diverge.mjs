// Files where the built chunker's heading lines differ from a CommonMark-style fence and front-matter reading.
import { readFileSync } from 'node:fs'; import { execSync } from 'node:child_process';
import { MarkdownExtractor } from '../../../../../dist/ast/extractors/markdown.js';
// CommonMark: a backtick fence's info string holds no backtick.
const fenceOf = (l) => { const m = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(l.replace(/\r$/, '')); return m && m[1][0] === '`' && m[2].includes('`') ? null : m; };
const HEAD = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
function reference(lines) { // heading line numbers at depth <= 2, fences by char and length, closers without info string, YAML front matter skipped
  const out = []; let open = null; let i = 0;
  if (lines[0] === '---') { const end = lines.indexOf('---', 1); if (end > 0) i = end + 1; }
  for (; i < lines.length; i++) { const l = lines[i]; const m = fenceOf(l);
    if (m) { if (!open) { if (process.env.LENIENT && !lines.slice(i + 1).some((x) => { const c = fenceOf(x); return c && c[1][0] === m[1][0] && c[1].length >= m[1].length && c[2].trim() === ""; })) { continue; } else { open = m[1]; continue; } } if (m[1][0] === open[0] && m[1].length >= open.length && m[2].trim() === '') { open = null; continue; } }
    if (open) continue; const h = HEAD.exec(l); if (h && h[1].length <= 2) out.push(i + 1); }
  return out;
}
for (const root of process.argv.slice(2)) {
  const files = execSync(`find ${root} -name '*.md' -not -path '*/node_modules/*' -not -path '*/.git/*'`, { maxBuffer: 1 << 28 }).toString().split('\n').filter(Boolean);
  let diff = 0; const ex = [];
  for (const f of files) { const src = readFileSync(f, 'utf8');
    const built = new MarkdownExtractor().extract(src, 'x.md', 0, { chunkSplitThreshold: 1e9, markdownHeadingDepth: 2 }).chunks.filter((c) => (c.symbol_name ?? c.symbolName).includes(" > ")).map((c) => c.start_line ?? c.startLine);
    const ref = reference(src.split('\n'));
    if (built.join() !== ref.join()) { diff++; if (ex.length < 6) ex.push(f.slice(root.length + 1) + ` built ${built.length} ref ${ref.length}`); } }
  console.log(root.split('/').pop(), 'md files', files.length, 'heading lines differ in', diff); for (const e of ex) console.log('   ', e);
}
