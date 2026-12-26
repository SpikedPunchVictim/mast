import { project, withServer, B, strip, put, pause } from './lib.mjs'; import { symlinkSync, chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'; import { join, basename } from 'node:path'; import { execFileSync } from 'node:child_process';
const out = project({ 'secret.ts': 'export function secretFn() { return "TOPSECRET"; }\n', 'secret.md': '# Hidden\n\nTOPSECRET\n' });
const repo = project({ 'src/a.ts': 'export function alpha() {}\n', 'docs/a.md': '# A\n\n## One\n\ntext\n', 'docs/b.md': '# B\n\n## Two\n\ntext\n', 'docs/noread.md': '# NR\n', 'docs/UP.MD': '# Upper\n\nuppercaseword\n', 'src/Up.TS': 'export function upperTs() {}\n' });
symlinkSync(out, join(repo, 'linkdir')); symlinkSync(join(out, 'secret.ts'), join(repo, 'src/link.ts')); symlinkSync(join(out, 'secret.md'), join(repo, 'docs/link.md'));
const up = `../${basename(out)}`; chmodSync(join(repo, 'docs/noread.md'), 0); 
await withServer({ build: B, repo }, async ({ ask, log }) => {
  const q = async (t, a, ms = 8000) => { const r = await Promise.race([ask(t, a).catch((e) => ({ failed: true, text: String(e), notes: [] })), pause(ms).then(() => null)]); console.log(t, JSON.stringify(a), '\n    ', r === null ? `NO ANSWER in ${ms} ms` : JSON.stringify(strip(r)).slice(0, 650)); return r; };
  for (const p of [`${up}/secret.ts`, 'linkdir/secret.ts', 'src/link.ts', join(out, 'secret.ts')]) { await q('mast_exports', { file_path: p }); await q('mast_dependencies', { file_path: p }); }
  await q('mast_search', { query: 'secretFn' });
  for (const p of [`${up}/secret.md`, 'linkdir/secret.md', 'docs/link.md', join(out, 'secret.md')]) { await q('mast_outline', { paths: [p], limit: 5 }); await q('mast_outline', { paths: [p] }); await q('mast_section', { sections: [{ file_path: p, heading: 'Hidden' }] }); }
  await q('mast_outline', { paths: ['docs/a.md', 'docs/noread.md', 'docs/gone.md'] }); await q('mast_outline', { paths: ['docs'] }); await q('mast_outline', { paths: ['./docs/a.md', join(repo, 'docs/b.md'), 'docs/UP.MD'] });
  await q('mast_outline', { file_path: 'docs' }); await q('mast_search', { query: 'uppercaseword' }); await q('mast_search', { query: 'upperTs' });
  await q('mast_section', { sections: [{ file_path: 'docs/a.md' }] }); await q('mast_section', { sections: [{ file_path: 'docs/a.md', heading: 'one' }, { file_path: 'docs/noread.md', heading: 'NR' }] });
  await q('mast_status', {}); console.log(log());
  execFileSync('mkfifo', [join(repo, 'docs/pipe.md')]); await q('mast_outline', { paths: ['docs/pipe.md'] }); await q('mast_search', { query: 'alpha' });
});
process.exit(0)
