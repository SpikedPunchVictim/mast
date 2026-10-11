// usage: node scen.mjs [name filter]
// Each scenario: files -> full index -> one or more edit steps each followed by an incremental run
// -> compare the stored graph with a fresh full index of the same tree.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
const S = '$T/s32-review';
const CLI = process.env.MAST_CLI ?? '$T/s32-review/new/dist/cli/index.js';
const root = join(S, process.env.SCEN_ROOT ?? 'scen');
const write = (dir, files) => { for (const [p, c] of Object.entries(files)) { const f = join(dir, p); if (c === null) { rmSync(f, { force: true }); continue; } mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, c); } };
const index = (dir, state, inc) => execFileSync('node', [CLI, 'index', dir, '--state-dir', state, ...(inc && process.env.INC_FLAG !== '0' ? ['--incremental'] : [])], { encoding: 'utf8' }).trim().split('\n').pop();
const dump = (state) => execFileSync(join(S, 'scripts/dump.sh'), [state], { encoding: 'utf8' });
const { scenarios } = await import(process.env.SCEN_FILE ?? './scenarios.mjs');
const filter = process.argv[2];
let bad = 0, ran = 0;
for (const [name, sc] of Object.entries(scenarios)) {
  if (filter && !name.includes(filter)) continue;
  const dir = join(root, name);
  rmSync(dir, { recursive: true, force: true });
  const proj = join(dir, 'proj'), inc = join(dir, 'inc'), full = join(dir, 'full');
  write(proj, sc.files);
  const out = [index(proj, inc, false)];
  for (const step of sc.steps) { write(proj, step); out.push(index(proj, inc, true)); }
  out.push(index(proj, full, false));
  const a = dump(inc), b = dump(full);
  writeFileSync(join(dir, 'inc.dump'), a); writeFileSync(join(dir, 'full.dump'), b);
  ran++;
  const al = new Set(a.split('\n')), bl = new Set(b.split('\n'));
  const onlyInc = [...al].filter((l) => !bl.has(l)), onlyFull = [...bl].filter((l) => !al.has(l));
  const chainEdges = b.split('\n').filter((l) => l.includes('POTENTIAL_CALL')).length;
  if (onlyInc.length || onlyFull.length) { bad++; console.log(`DIFF ${name}\n  runs: ${out.join(' | ')}\n  only incremental:\n    ${onlyInc.join('\n    ')}\n  only full:\n    ${onlyFull.join('\n    ')}`); }
  else console.log(`same ${name}  (calls ${chainEdges}, member_types ${(b.match(/ is /g) ?? []).length}, chain_reads ${(b.match(/ read /g) ?? []).length})  ${process.env.VERBOSE ? out.join(' | ') : ''}`);
  if (sc.expect) { for (const e of sc.expect) if (!b.includes(e)) console.log(`  !! full index lacks expected line: ${e}`); }
  if (sc.absent) { for (const e of sc.absent) if (b.includes(e)) console.log(`  !! full index has line that should be absent: ${e}`); }
}
console.log(`${ran} scenarios, ${bad} differ`);
