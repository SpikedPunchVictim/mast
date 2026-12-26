import { project, pause, ROOT } from './lib.mjs'; import { createRequire } from 'node:module'; import { renameSync, rmSync } from 'node:fs'; import { join } from 'node:path';
const w = createRequire(join(ROOT, 'build/package.json'))('@parcel/watcher');
const r = project({ 'src/app/x/use.ts': 'x', 'src/gone/g.ts': 'x' }); const o = project({ 'mod/n.ts': 'x' }); await pause(1500);
let label = ''; const s = await w.subscribe(r, (e, ev) => console.log(label, e?.message ?? '', ev.map((x) => `${x.type} ${x.path.slice(r.length + 1)}`))); await pause(800);
label = 'rename folder'; renameSync(join(r, 'src/app'), join(r, 'src/feature')); await pause(1500);
label = 'move folder in'; renameSync(join(o, 'mod'), join(r, 'src/mod')); await pause(1500);
label = 'rm -rf folder'; rmSync(join(r, 'src/gone'), { recursive: true }); await pause(1500); await s.unsubscribe();
