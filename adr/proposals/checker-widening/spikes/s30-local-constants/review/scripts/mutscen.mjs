// usage: node mutscen.mjs Mxx [Myy...] -- applies a mutation to wt/, builds wt/dist-mut, runs all 60 scenarios with it,
// reports (a) scenarios where incremental != full under the mutated build, (b) scenarios whose mutated FULL index differs from the real build's full index (scen-base/)
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const S = '$T/s32-review';
const wt = `${S}/wt`;
const src = readFileSync(`${S}/scripts/mutate.mjs`, 'utf8');
const M = eval(src.slice(src.indexOf('const M = [') + 10, src.indexOf('];\nconst wide') + 1));
for (const id of process.argv.slice(2)) {
  const m = M.find((x) => x[0].startsWith(id)); if (!m) { console.log('no ' + id); continue; }
  const [name, file, from, to] = m; const path = `${wt}/${file}`; const original = readFileSync(path, 'utf8');
  if (!original.includes(from)) { console.log('NOT APPLIED ' + name); continue; }
  writeFileSync(path, original.replace(from, to));
  try {
    const b = spawnSync(`${wt}/node_modules/.bin/tsc`, ['-p', 'tsconfig.json', '--outDir', `${wt}/dist-mut`, '--noCheck'], { cwd: wt, encoding: 'utf8' });
    if (b.status !== 0) { console.log(`BUILD FAILED ${name}\n${b.stdout.slice(0, 400)}`); continue; }
    let incDiff = [], total = 0;
    for (const f of ['./scenarios.mjs', './scenarios2.mjs']) {
      const r = spawnSync('node', [`${S}/scripts/scen.mjs`], { cwd: `${S}/scripts`, encoding: 'utf8', env: { ...process.env, MAST_CLI: `${wt}/dist-mut/cli/index.js`, SCEN_FILE: f } });
      const out = r.stdout + r.stderr;
      incDiff.push(...[...out.matchAll(/^DIFF (\S+)/gm)].map((x) => x[1]));
      total += Number(/(\d+) scenarios/.exec(out)?.[1] ?? 0);
      if (r.status !== 0) console.log('  runner error: ' + out.slice(-300));
    }
    const d = spawnSync('zsh', ['-c', `cd ${S}; for n in $(ls scen-base); do cmp -s scen/$n/full.dump scen-base/$n/full.dump || echo $n; done`], { encoding: 'utf8' });
    const fullDiff = d.stdout.trim().split('\n').filter(Boolean);
    console.log(`${name}\n   ran ${total}; incremental!=full in ${incDiff.length}: ${incDiff.join(' ')}\n   mutated full != real full in ${fullDiff.length}: ${fullDiff.join(' ')}`);
  } finally { writeFileSync(path, original); }
}
