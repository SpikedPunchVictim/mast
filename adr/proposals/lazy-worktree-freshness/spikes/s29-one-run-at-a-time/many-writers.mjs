// Many processes update one index at once; afterwards it must hold what the finished index held.
// usage: many-writers.mjs <mast checkout> <build> <throwaway repo> <finished index of it> <new state folder> <rounds> <classes to edit>
// Each round adds a member to that many classes that extend another, then restores the files. Two servers are asked
// and two `mast index --incremental` run meanwhile. Compare <new state folder> with the finished index after it.
import { spawn } from 'node:child_process';
import { constants, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [mast, build, repo, base, state, rounds, count] = process.argv.slice(2);
const { withServer, cliOf, git, pause } = await import(join(mast, 'eval-suite/workbench.mjs'));
cpSync(base, state, { recursive: true, mode: constants.COPYFILE_FICLONE });
const indexed = new Set(Object.keys(JSON.parse(readFileSync(join(base, 'file_manifest.json'), 'utf8'))));
const CLASS = /^(export (?:abstract )?class \w+ extends [\w.]+ (?:implements [\w, ]+ )?\{)$/m;
const all = git(repo, 'ls-files', '*.ts').split('\n').filter((f) => indexed.has(f)).map((path) => ({ path, text: readFileSync(join(repo, path), 'utf8') })).filter(({ text }) => CLASS.test(text));
const edited = all.filter((_, i) => i % Math.max(1, Math.floor(all.length / Number(count))) === 0).slice(0, Number(count));
const codes = [];
const run = () => new Promise((done) => {
  let said = '';
  const child = spawn(process.execPath, [cliOf(build), 'index', repo, '--incremental', '--state-dir', state], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (data) => { said += data; });
  child.on('exit', (code) => { codes.push(code); if (code !== 0) console.log(said.slice(0, 300)); done(); });
});
const slow = [];
const from = Date.now();
await withServer({ build, repo, state }, (one) => withServer({ build, repo, state }, async (two) => {
  const symbols = ['deepCopy', 'execute', 'run'];
  for (let i = 0; i < Number(rounds) * 2; i++) {
    for (const { path, text } of edited) writeFileSync(join(repo, path), i % 2 === 0 ? text.replace(CLASS, `$1\n\tprobe${i}(): number { return ${i}; }`) : text);
    let isRunning = true;
    const runs = Promise.all([run(), pause(300).then(run)]).then(() => { isRunning = false; });
    const asking = [one, two].map(async ({ ask }, n) => {
      for (let q = n; isRunning; q++) {
        const { ms, failed, text } = await ask('mast_callers', { symbol: symbols[q % 3] });
        slow.push(ms);
        if (failed) console.log('failed:', text.slice(0, 200));
      }
    });
    await Promise.all([runs, ...asking]);
  }
}));
await run();
slow.sort((a, b) => a - b);
console.log(`${edited.length} classes, ${codes.length} runs, exit codes ${[...new Set(codes)].join()}, ${slow.length} questions, median ${slow[slow.length >> 1]} ms, slowest ${slow.at(-1)} ms, ${((Date.now() - from) / 1000).toFixed(0)} s in all; repo clean: ${git(repo, 'status', '--short') === ''}`);
