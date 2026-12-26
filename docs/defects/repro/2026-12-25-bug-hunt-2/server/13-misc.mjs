import { project, withServer, B, put, pause, strip } from './lib.mjs'; import { rmSync } from 'node:fs'; import { join } from 'node:path';
const repo = project({ 'src/a.ts': 'export function alpha() { return 1; }\n', 'src/b.ts': 'export function beta() {}\n' });
await withServer({ build: B, repo, flags: ['--watch'] }, async ({ ask }) => { await pause(3500);
  rmSync(join(repo, 'src/a.ts')); console.log('signature just after delete (watch)', JSON.stringify(strip(await ask('mast_signature', { symbol: 'alpha' }))));
  console.log('exports just after delete (watch)', JSON.stringify(strip(await ask('mast_exports', { file_path: 'src/a.ts' }))));
  for (const a of [{}, { since_minutes: 5 }, { scope: 'session' }, { scope: 'session', since_minutes: 1 }, { scope: 'all' }]) console.log('efficiency', JSON.stringify(a), JSON.stringify(strip(await ask('mast_efficiency', a))).slice(0, 420));
  console.log('unknown argument', JSON.stringify(strip(await ask('mast_search', { query: 'beta', filePattern: 'nothing/**', path: 'x' }))).slice(0, 200));
  console.log('language ts', JSON.stringify(strip(await ask('mast_search', { query: 'beta', language: 'ts' }))).slice(0, 200)); });
