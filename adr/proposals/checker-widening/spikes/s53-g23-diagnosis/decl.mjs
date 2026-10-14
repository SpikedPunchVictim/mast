// usage: node decl.mjs <g23.jsonl> <xs.jsonl> <substring-of-root+detail> <n> [cls prefix]  prints sampled records with the declaring line of the receiver head
import fs from 'node:fs';
const L = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const g = L(process.argv[2]), xs = L(process.argv[3]); const pat = process.argv[4]; const n = +process.argv[5]; const cls = process.argv[6] ?? '';
const R = '$T/vscode-ref/';
const idx = g.map((_, i) => i).filter((i) => (g[i].root + ' | ' + g[i].detail).includes(pat) && xs[i].cls.startsWith(cls));
console.log(idx.length, 'matches');
const step = Math.max(1, Math.floor(idx.length / n));
for (let j = 0; j < n; j++) {
  const i = idx[j * step]; if (i === undefined) break;
  const [f, ln] = [g[i].at.slice(0, g[i].at.lastIndexOf(':')), +g[i].at.slice(g[i].at.lastIndexOf(':') + 1)];
  const lines = fs.readFileSync(R + f, 'utf8').split('\n');
  const head = (g[i].text.match(/^[\s(]*([A-Za-z_$][\w$]*)/) ?? [])[1];
  let d = ''; for (let k = ln - 1; k >= Math.max(0, ln - 120); k--) { if (new RegExp(`\\b(const|let|var|for \\(const|for \\(let)\\s+${head}\\b|[(,]\\s*${head}\\s*[:,)=]`).test(lines[k])) { d = `${k + 1}: ${lines[k].trim().slice(0, 130)}`; break; } }
  console.log(`${xs[i].cls.slice(0, 3)} ${f.split('/').pop()}:${ln} | ${g[i].text.slice(0, 70)} -> ${g[i].pair.split(' > ')[1].split(':').pop()}\n     decl ${d}\n     emitted ${JSON.stringify(xs[i].emitted).slice(0, 120)}`);
}
