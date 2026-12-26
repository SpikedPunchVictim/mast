// usage: two-servers.mjs <build> <checkout> <new state folder> [names, A,B]. Servers started at once on an index not yet built.
import { withServer, pause } from '../../../../../eval-suite/workbench.mjs';
const [build, repo, state, names = 'A,B'] = process.argv.slice(2);
const t = Date.now();
await Promise.all(names.split(',').map((name) => withServer({ build, repo, state }, async ({ ask, log }) => {
  for (let i = 0; i < 40; i++) {
    const { ms, failed, text, notes, body } = await ask('mast_callers', { symbol: 'isUndefined' });
    if (failed || i === 0 || notes.length === 0) console.log(name, ((Date.now() - t) / 1000).toFixed(1) + 's', ms + ' ms', failed ? text.slice(0, 150) : body.summary.verified_count + ' callers', 'notes:', notes.length);
    if (!failed && notes.length === 0) break;
    await pause(500);
  }
  console.log(name, log().trim().split('\n').slice(0, 3).join(' / ').slice(0, 200));
})));
