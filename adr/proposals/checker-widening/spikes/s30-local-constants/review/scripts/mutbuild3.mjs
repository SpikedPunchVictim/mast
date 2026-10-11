// usage: node mutbuild3.mjs M04 M07 ... -- builds each named mutant of mutate3.mjs into mutbuilds/<id>/dist
import { readFileSync, writeFileSync, rmSync, mkdirSync, symlinkSync, existsSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { M } from './mutate3.mjs';
const S = '$T/s32-review';
const wt = `${S}/wt`;
for (const id of process.argv.slice(2)) {
  const m = M.find(([name]) => name.startsWith(id + ' '));
  if (!m) { console.log(`no mutant ${id}`); continue; }
  const [name, file, from, to] = m;
  const path = `${wt}/${file}`;
  const original = readFileSync(path, 'utf8');
  writeFileSync(path, original.replace(from, to));
  try {
    const out = `${S}/mutbuilds/${id}`;
    rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
    const r = spawnSync(`${wt}/node_modules/.bin/tsc`, ['--outDir', `${out}/dist`, '--noEmitOnError', 'false'], { cwd: wt, encoding: 'utf8' });
    if (!existsSync(`${out}/node_modules`)) symlinkSync(`${wt}/node_modules`, `${out}/node_modules`);
    cpSync(`${wt}/package.json`, `${out}/package.json`);
    console.log(`${id} built ${r.status === 0 ? 'clean' : 'WITH TYPE ERRORS: ' + r.stdout.split('\n').slice(0, 2).join(' | ')}`);
  } finally { writeFileSync(path, original); }
}
