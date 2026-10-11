// usage: node mutproj.mjs Mxx... -- mutated build (wt/dist-mut) full-indexes proj/; diff of the dump against new.dump (real build)
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const S = '$T/s27-review';
const wt = `${S}/wt`;
const src = readFileSync(`${S}/scripts/mutate.mjs`, 'utf8');
const M = eval(src.slice(src.indexOf('const M = [') + 10, src.indexOf('];\nconst wide') + 1));
const real = new Set(readFileSync(`${S}/new.dump`, 'utf8').split('\n'));
for (const id of process.argv.slice(2)) {
  const m = M.find((x) => x[0].startsWith(id)); const [name, file, from, to] = m; const path = `${wt}/${file}`; const original = readFileSync(path, 'utf8');
  writeFileSync(path, original.replace(from, to));
  try {
    const b = spawnSync(`${wt}/node_modules/.bin/tsc`, ['-p', 'tsconfig.json', '--outDir', `${wt}/dist-mut`, '--noCheck'], { cwd: wt, encoding: 'utf8' });
    if (b.status !== 0) { console.log('BUILD FAILED ' + name); continue; }
    rmSync(`${S}/state-mut`, { recursive: true, force: true });
    spawnSync('node', [`${wt}/dist-mut/cli/index.js`, 'index', `${S}/proj`, '--state-dir', `${S}/state-mut`], { encoding: 'utf8' });
    const mut = new Set(spawnSync(`${S}/scripts/dump.sh`, [`${S}/state-mut`], { encoding: 'utf8' }).stdout.split('\n'));
    const plus = [...mut].filter((l) => !real.has(l)), minus = [...real].filter((l) => !mut.has(l));
    const e = (a) => a.filter((l) => l.includes('\t')).length;
    console.log(`${name}\n   lines only mutated: ${plus.length} (edges ${e(plus)}); only real: ${minus.length} (edges ${e(minus)})\n     ${[...plus.filter((l)=>l.includes('\t')).slice(0, 3).map((l) => '+ ' + l), ...minus.filter((l)=>l.includes('\t')).slice(0, 3).map((l) => '- ' + l)].join('\n     ')}`);
  } finally { writeFileSync(path, original); }
}
