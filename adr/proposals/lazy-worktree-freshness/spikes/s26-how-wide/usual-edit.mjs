// usage: [PROFILE=1] usual-edit.mjs <built mast> <repo> <index> <symbol> <file>...
// What a question costs after the usual edit: a line added at the end of one file, then "who calls this?".
// Run from the root of mast. The files are put back. PROFILE=1 prints the SQL of the last question.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { withServer, pause } = await import(join(process.cwd(), 'eval-suite/workbench.mjs'));
const [build, repo, state, symbol, ...files] = process.argv.slice(2);
const before = new Map(files.map((file) => [file, readFileSync(join(repo, file), 'utf8')]));
const nodeFlags = process.env.PROFILE ? ['--import', join(process.cwd(), 'eval-suite/profile.mjs')] : [];
try {
  await withServer({ build, repo, state, nodeFlags }, async ({ ask, pid, log }) => {
    const callers = () => ask('mast_callers', { symbol, include_potential: false });
    const took = async (name) => { const { ms, failed, text } = await callers(); console.log(name.padEnd(50), String(ms).padStart(6), 'ms', failed ? text.slice(0, 150) : ''); };
    await took('first question'); await pause(3000); await took('nothing changed'); await took('nothing changed');
    let mark = 0;
    for (const file of files) {
      if (process.env.PROFILE) { process.kill(pid, 'SIGUSR2'); await pause(300); mark = log().length; }
      appendFileSync(join(repo, file), '\n// edited\n');
      await took(file.slice(-50)); await took('  again');
    }
    if (process.env.PROFILE) { process.kill(pid, 'SIGUSR2'); await pause(300); console.log(log().slice(mark).split('\n').filter((line) => !line.startsWith('[mast]')).slice(0, 22).map((line) => line.slice(0, 200)).join('\n')); }
  });
} finally { for (const [file, text] of before) writeFileSync(join(repo, file), text); }
