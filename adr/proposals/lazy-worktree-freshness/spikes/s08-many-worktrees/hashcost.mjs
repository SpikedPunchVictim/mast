import { execFileSync } from 'node:child_process'; import { join } from 'node:path';
const [, , dist, wt] = process.argv; const m = (p) => import(join(dist, p));
const { resolveConfig } = await m('store/config.js'); const { walkProject } = await m('indexer/walker.js'); const { hasStoredContent, gitBlobHash } = await m('store/file-stamp.js'); const { readFileSync } = await import('node:fs');
const c = resolveConfig({ projectRoot: wt }); const files = await walkProject(c);
const g = (...a) => execFileSync('git', ['-c', 'core.fsmonitor=false', ...a], { cwd: wt, maxBuffer: 1 << 28 }).toString();
for (let k = 0; k < 2; k++) {
  let a = performance.now(); const own = new Map(files.map((f) => [f.relativePath, gitBlobHash(readFileSync(f.path))])); const t1 = performance.now() - a;
  a = performance.now(); const staged = new Map(g('ls-files', '-s', '-z').split('\0').filter(Boolean).map((l) => { const [h, p] = l.split('\t'); return [p, h.split(' ')[1]]; })); const t2 = performance.now() - a;
  a = performance.now(); const dirty = new Set(g('diff-files', '--name-only', '-z').split('\0')); const t3 = performance.now() - a;
  let agree = 0, differ = 0, absent = 0; for (const f of files) { const h = dirty.has(f.relativePath) ? undefined : staged.get(f.relativePath); if (h === undefined) absent++; else if (h === own.get(f.relativePath)) agree++; else differ++; }
  console.log(`read+hash ${Math.round(t1)} ms | ls-files -s ${Math.round(t2)} ms | diff-files ${Math.round(t3)} ms | agree ${agree} differ ${differ} absent ${absent}`);
}
