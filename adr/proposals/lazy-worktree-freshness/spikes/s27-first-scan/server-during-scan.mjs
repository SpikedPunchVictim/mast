// usage: server-during-scan.mjs <build> <checkout> <new state folder> <symbol> <delay ms>
// What becomes of `mast index` building from scratch, and of a `mast serve` started on the
// same index <delay ms> later and asked over and over who calls <symbol>.
import { spawn } from 'node:child_process';
import { cliOf, pause, withServer } from '../../../../../eval-suite/workbench.mjs';

const [build, repo, state, symbol, delay] = process.argv.slice(2);
const start = Date.now();
const say = (...words) => console.log(`${((Date.now() - start) / 1000).toFixed(1)}s`, ...words);
let output = '';
let isIndexing = true;
const index = spawn(process.execPath, [cliOf(build), 'index', repo, '--state-dir', state]);
for (const stream of [index.stdout, index.stderr]) stream.on('data', (data) => { output += data; });
index.on('exit', (code) => {
  isIndexing = false;
  say('mast index: exit', code, output.split('\n').filter((line) => /ERROR|Error|files:/.test(line)).slice(0, 4).join(' | ').slice(0, 400));
});
await pause(Number(delay));
await withServer({ build, repo, state }, async ({ ask, log }) => {
  say('server ready');
  let last = '';
  for (let after = 0; after < 5;) {
    if (!isIndexing) after++;
    const { ms, failed, text, notes, body } = await ask('mast_callers', { symbol });
    const answer = failed ? `error: ${text.slice(0, 160)}` : `${body.summary.verified_count} callers, warnings: ${Object.keys(body).filter((key) => /pending|empty|unindexed|index|note|incomplete/.test(key)).map((key) => `${key}=${JSON.stringify(body[key]).slice(0, 60)}`).join(' ')}${notes.length > 0 ? ` + note: ${notes.join(' ').slice(0, 60)}` : ''}`;
    if (answer !== last || ms > 1000) say(`${ms} ms`, answer);
    last = answer;
    await pause(1000);
  }
  console.log(log().split('\n').filter((line) => line.trim() !== '').slice(0, 14).map((line) => `  | ${line.slice(0, 220)}`).join('\n'));
});
if (isIndexing) index.kill();
