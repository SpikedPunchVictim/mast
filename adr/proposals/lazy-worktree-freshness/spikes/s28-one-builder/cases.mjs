// usage: cases.mjs <build> <checkout> <base for new state folders>
import { spawn } from 'node:child_process';
const [build, repo, base] = process.argv.slice(2);
const cli = `${build}/dist/cli/index.js`;
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
function start(name, args, stdin = 'ignore') {
  const t = Date.now(); let out = '';
  const child = spawn(process.execPath, [cli, ...args], { stdio: [stdin, 'pipe', 'pipe'], cwd: repo });
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
  const done = new Promise((r) => { child.on('exit', (code, signal) => { r(`${name}: ${signal ?? `exit ${code}`} after ${((Date.now() - t) / 1000).toFixed(1)} s | ${out.trim().split('\n').join(' / ').slice(0, 260)}`); }); });
  return { child, done };
}
{ const st = `${base}-kill`; const a = start('killed builder', ['index', repo, '--state-dir', st]); await pause(1500);
  const b = start('second index', ['index', repo, '--state-dir', st]); await pause(1000); a.child.kill('SIGKILL'); console.log(await a.done); console.log(await b.done); }
{ const st = `${base}-leave`; const a = start('builder', ['index', repo, '--state-dir', st]); await pause(700);
  const s = start('server whose client leaves', ['serve', '--state-dir', st], 'pipe'); await pause(1200); s.child.stdin.end(); console.log(await s.done); console.log(await a.done); }
{ const st = `${base}-term`; const a = start('interrupted builder', ['index', repo, '--state-dir', st]); await pause(1500);
  const b = start('index after ctrl-C', ['index', repo, '--state-dir', st]); await pause(1000); a.child.kill('SIGINT'); console.log(await a.done); console.log(await b.done); }
