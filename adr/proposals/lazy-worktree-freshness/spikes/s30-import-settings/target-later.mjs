// An import through an alias or of a workspace package, written before the file it names.
// usage: TMPDIR=<empty folder> BUILD=<build> node target-later.mjs
import { mast, project, put, withServer, BUILD } from '../../../../../docs/defects/repro/2026-12-25-bug-hunt/lib.mjs';
const target = 'export function foo() { return 1; }\n';
const cases = {
  'relative path': ['./src/m.js', 'src/m.ts', {}],
  'tsconfig alias': ['@app/m', 'src/m.ts', { 'tsconfig.json': '{"compilerOptions":{"paths":{"@app/*":["./src/*"]}}}' }],
  'match-all alias': ['m', 'src/m.ts', { 'tsconfig.json': '{"compilerOptions":{"paths":{"*":["./src/*"]}}}' }],
  'workspace package entry': ['@x/a', 'packages/a/src/m.ts', { 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n', 'packages/a/package.json': '{"name":"@x/a","main":"src/m.ts"}' }],
  'workspace package file': ['@x/a/src/m', 'packages/a/src/m.ts', { 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n', 'packages/a/package.json': '{"name":"@x/a"}' }],
};
await Promise.all(Object.entries(cases).map(async ([name, [spec, file, settings]]) => {
  const r = project({ ...settings, 'use.ts': `import { foo } from '${spec}';\nexport function go() { return foo(); }\n`, 'other.ts': 'export const x = 1;\n' });
  mast(r, 'index');
  await withServer({ build: BUILD, repo: r }, async (s) => {
    const callers = async () => { const a = await s.ask('mast_callers', { symbol: 'foo', include_potential: false }); return a.failed ? a.text.slice(0, 80) : JSON.stringify(a.body.verified_callers.map((c) => c.file_path)) + a.notes.join(' ').slice(0, 80); };
    await callers();
    put(r, { [file]: target });
    const after = await callers();
    await s.ask('mast_reindex', { full: true });
    console.log(`${name.padEnd(24)} file created: ${after.padEnd(12)} after a full reindex: ${await callers()}`);
  });
}));
