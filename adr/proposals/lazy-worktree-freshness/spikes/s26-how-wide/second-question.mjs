// usage: second-question.mjs <built mast> <repo> <index> <symbol> <file>
// Is the question after the one that takes an edit in slower than others, asked at once and 1 s later, in turns?
// Run from the root of mast. The file is put back.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { withServer, pause } = await import(join(process.cwd(), 'eval-suite/workbench.mjs'));
const [build, repo, state, symbol, file] = process.argv.slice(2);
const at = join(repo, file); const before = readFileSync(at, 'utf8');
const median = (all) => [...all].sort((a, b) => a - b)[all.length >> 1];
const took = { 'nothing changed': [], 'after the edit': [], 'second, at once': [], 'second, 1 s later': [] };
try {
  await withServer({ build, repo, state }, async ({ ask }) => {
    const callers = async (name) => { took[name]?.push((await ask('mast_callers', { symbol, include_potential: false })).ms); };
    await callers(''); await pause(4000);
    for (let i = 0; i < 12; i++) {
      await callers('nothing changed');
      appendFileSync(at, `\n// edit ${i}\n`);
      await callers('after the edit');
      const later = i % 4 === 1 || i % 4 === 2;
      if (later) await pause(1000);
      await callers(later ? 'second, 1 s later' : 'second, at once');
      await pause(1000);
    }
  });
} finally { writeFileSync(at, before); }
for (const [name, all] of Object.entries(took)) console.log(name.padEnd(18), 'median', String(median(all)).padStart(5), 'ms   all', all.join(' '));
