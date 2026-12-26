import { project, withServer, B, put, pause } from './lib.mjs';
const repo = project({ 'src/a.ts': 'export function alpha() {}\n', 'mast.config.json': '{"file_extensions":["ts"]}' });
await withServer({ build: B, repo, flags: ['--watch'] }, async ({ ask, log }) => { await pause(3000); put(repo, { 'src/b.ts': 'export function beta() {}\n' }); await pause(4000); console.log('file_extensions ["ts"], watch, new file:', JSON.stringify((await ask('mast_search', { query: 'beta' })).body.results.length), JSON.stringify((await ask('mast_search', { query: 'alpha' })).body.results.length), log()); });
