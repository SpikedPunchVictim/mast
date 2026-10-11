// usage: node split.mjs <srcProj> <dstProj> -- one function per call statement, so every call site has its own caller row
import { readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
const [src, dst] = process.argv.slice(2);
const KEEP = new Set(['shadow2', 'tx', 'scoped', 'scopedTool', 'cj']);
mkdirSync(`${dst}/src`, { recursive: true });
copyFileSync(`${src}/tsconfig.json`, `${dst}/tsconfig.json`);
for (const f of readdirSync(`${src}/src`)) {
  const lines = readFileSync(`${src}/src/${f}`, 'utf8').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\/\*\*.*\*\/ )?(export )?(async )?function(\*?) (\w+)(\(.*\).*) \{$/.exec(lines[i]);
    if (!m || KEEP.has(m[5])) { out.push(lines[i]); continue; }
    const jsdoc = out.length && /^\/\*\* @param/.test(out[out.length - 1]) ? out.pop() : null;
    let n = 0, pending = '';
    for (i++; lines[i] !== '}'; i++) {
      pending += (pending ? ' ' : '') + lines[i].trim();
      if (!/[;}]$/.test(pending)) continue;
      if (jsdoc) out.push(jsdoc);
      out.push(`${m[2] ?? ''}${m[3] ?? ''}function${m[4]} ${m[5]}_${++n}${m[6]} { ${pending} }`);
      pending = '';
    }
  }
  writeFileSync(`${dst}/src/${f}`, out.join('\n'));
}
