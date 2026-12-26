import { project, withServer, B, show, strip } from './lib.mjs';
const repo = project({
 'src/a.ts': `import { z } from './z.js';\nexport function alpha(x: number): number { return z(x); }\nexport interface Shape { area(): number }\nexport class Sq implements Shape { area() { return 1; } }\nexport const User = { parse(v: unknown) { return v; } };\nexport type User = { id: string };\n`,
 'src/z.ts': `export function z(x: number) { return x; }\n`,
 'src/authz/b.ts': `export function authzB() {}\n`, 'src/auth/c.ts': `export function authC() {}\n`,'src/auth/deep/d.ts': `export function authD() {}\n`,
 'src/ui/App.tsx': `export function App() { return null; }\n`,
 'src/index.ts': `export { alpha } from './a.js';\nexport * from './z.js';\nexport { default as Dflt } from './d.js';\n`,
 'src/d.ts': `const hidden = 1;\nfunction late() {}\nexport { late, hidden as shown };\nexport default function () { return 2; }\n`,
 'docs/x.md': `# T\n\n## A\n\ntext\n`,
});
await withServer({ build: B, repo }, async ({ ask }) => {
  const q = async (t, a) => show(`${t} ${JSON.stringify(a)}`, JSON.stringify(strip(await ask(t, a))));
  await q('mast_exports', { file_path: 'src/a.ts' });
  for (const p of ['./src/a.ts', `${repo}/src/a.ts`, 'src//a.ts', 'src\\a.ts', 'src/ui/../a.ts', 'src/A.ts', 'src/nope.ts', '../../etc/passwd','src','docs/x.md','src/d.ts','src/index.ts']) await q('mast_exports', { file_path: p });
  for (const p of ['src/a.ts','./src/a.ts', `${repo}/src/a.ts`, 'src/nope.ts']) await q('mast_dependencies', { file_path: p });
  for (const p of ['src/a.ts','./src/a.ts', `${repo}/src/a.ts`]) await q('mast_signature', { symbol: 'alpha', file_path: p });
  for (const p of ['./src/z.ts', `${repo}/src/z.ts`]) await q('mast_callers', { symbol: 'z', file_path: p });
  for (const f of ['**/*.{ts,tsx}', 'src/ui/*.tsx', './src/**', 'src', 'src/', '*.ts', '**/[ab].ts','!**/*.tsx', `${repo}/src/**`]) { await q('mast_search', { query: 'App', file_pattern: f }); await q('mast_project_skeleton', { file_pattern: f }); }
  for (const d of ['src/auth', './src/auth', 'src/auth/', '.', '', '/', `${repo}/src/auth`, 'src/nope']) await q('mast_project_skeleton', { directory: d });
  await q('mast_project_skeleton', { max_depth: 1 }); await q('mast_project_skeleton', { directory: 'src', max_depth: 1 });
  await q('mast_implementors', { interface_name: 'Shape' }); await q('mast_implementors', { interface_name: 'Nope' });
  await q('mast_search', { query: '' }); await q('mast_search', { query: '***' });await q('mast_signature', { symbol: 'Sq.area' });await q('mast_signature', { symbol: 'User' });
});
