// .md files with a CRLF line ending or a leading BOM, and a backtick fence line whose info string holds a backtick.
import { readFileSync } from 'node:fs'; import { execSync } from 'node:child_process';
for (const root of process.argv.slice(2)) {
  const files = execSync(`find ${root} -name '*.md' -not -path '*/node_modules/*' -not -path '*/.git/*'`, { maxBuffer: 1 << 28 }).toString().split('\n').filter(Boolean);
  let crlf = 0, crlfFence = 0, bom = 0, tick = 0; const ex = [];
  for (const f of files) { const s = readFileSync(f, 'utf8');
    if (s.includes('\r\n')) { crlf++; if (/^\s{0,3}(```|~~~)/m.test(s)) crlfFence++; }
    if (s.charCodeAt(0) === 0xfeff) { bom++; ex.push('bom ' + f.slice(root.length + 1)); }
    if (/^ {0,3}`{3,}[^`\n]*`/m.test(s)) { tick++; if (ex.length < 8) ex.push('tick ' + f.slice(root.length + 1)); } }
  console.log(root.split('/').pop(), 'md', files.length, 'crlf', crlf, 'crlf+fence', crlfFence, 'bom', bom, 'backtick-in-info', tick); for (const e of ex.slice(0, 8)) console.log('   ', e);
}
