// usage: node mutbuild.mjs <id-prefix>...  -- builds each named mutation of mutate2.mjs into mutbuilds/<id>/dist
import { readFileSync, writeFileSync, mkdirSync, symlinkSync, existsSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { M } from './mutate2.mjs';
const S = '$T/s28-review';
const mut = `${S}/mut`;
for (const id of process.argv.slice(2)) {
  const m = M.find(([name]) => name.startsWith(id + ' '));
  if (!m) { console.log(`no mutation ${id}`); continue; }
  const [name, file, from, to] = m;
  const path = `${mut}/${file}`;
  const original = readFileSync(path, 'utf8');
  if (!original.includes(from)) { console.log(`NOT APPLIED ${name}`); continue; }
  writeFileSync(path, original.replace(from, to));
  try {
    const out = `${S}/mutbuilds/${id}`;
    mkdirSync(out, { recursive: true });
    const r = spawnSync(`${mut}/node_modules/.bin/tsc`, ['-p', 'tsconfig.json', '--outDir', `${out}/dist`], { cwd: mut, encoding: 'utf8' });
    copyFileSync(`${mut}/package.json`, `${out}/package.json`);
    if (!existsSync(`${out}/node_modules`)) symlinkSync('$R/node_modules', `${out}/node_modules`);
    console.log(`${r.status === 0 ? 'built' : 'BUILD ERRORS (emitted anyway?)'} ${name} ${r.stdout.split('\n').slice(0, 3).join(' | ')}`);
  } finally { writeFileSync(path, original); }
}
