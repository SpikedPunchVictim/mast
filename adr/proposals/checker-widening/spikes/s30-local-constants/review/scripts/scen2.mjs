// usage: [MAST_CLI=..] [INC_FLAG=0] [SCEN_FILE=..] [SCEN_ROOT=..] node scen2.mjs [filter]
// Like scen.mjs, but the stored graph is compared with a fresh full index after EVERY step.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const S = '$T/s32-review';
const CLI = process.env.MAST_CLI ?? `${S}/new/dist/cli/index.js`;
const FULL_CLI = process.env.FULL_CLI ?? CLI;
const root = join(S, process.env.SCEN_ROOT ?? 'scen');
const write = (dir, files) => { for (const [p, c] of Object.entries(files)) { const f = join(dir, p); if (c === null) { rmSync(f, { force: true }); continue; } mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, c); } };
const index = (cli, dir, state, inc) => execFileSync('node', [cli, 'index', dir, '--state-dir', state, ...(inc && process.env.INC_FLAG !== '0' ? ['--incremental'] : [])], { encoding: 'utf8' }).trim().split('\n').pop();
const dump = (state) => execFileSync(join(S, 'scripts/dump.sh'), [state], { encoding: 'utf8' });
const { scenarios } = await import(process.env.SCEN_FILE ?? './scenarios3.mjs');
const filter = process.argv[2];
let bad = 0, ran = 0, steps = 0;
for (const [name, sc] of Object.entries(scenarios)) {
  if (filter && !name.includes(filter)) continue;
  const dir = join(root, name);
  rmSync(dir, { recursive: true, force: true });
  const proj = join(dir, 'proj'), inc = join(dir, 'inc');
  write(proj, sc.files);
  index(CLI, proj, inc, false);
  ran++;
  const sizes = [];
  let i = 0, differs = false;
  for (const step of [null, ...sc.steps]) {
    if (step !== null) { write(proj, step); index(CLI, proj, inc, true); }
    const full = join(dir, `full${i}`);
    index(FULL_CLI, proj, full, false);
    const a = dump(inc), b = dump(full);
    writeFileSync(join(dir, `inc${i}.dump`), a); writeFileSync(join(dir, `full${i}.dump`), b);
    const al = new Set(a.split('\n')), bl = new Set(b.split('\n'));
    const onlyInc = [...al].filter((l) => !bl.has(l)), onlyFull = [...bl].filter((l) => !al.has(l));
    sizes.push(`${b.split('\n').filter((l) => l.includes('POTENTIAL_CALL')).length}/${(b.match(/ is /g) ?? []).length}/${(b.match(/ read /g) ?? []).length}`);
    if (onlyInc.length || onlyFull.length) { differs = true; console.log(`DIFF ${name} after step ${i}\n  only incremental:\n    ${onlyInc.join('\n    ')}\n  only full:\n    ${onlyFull.join('\n    ')}`); }
    i++; steps++;
  }
  if (differs) bad++;
  console.log(`${differs ? 'DIFFERS' : 'same'} ${name}  calls/member_types/chain_reads per step: ${sizes.join(' ')}`);
}
console.log(`${ran} scenarios, ${steps} states compared, ${bad} differ`);
