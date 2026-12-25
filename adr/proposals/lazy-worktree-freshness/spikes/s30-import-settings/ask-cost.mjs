// What a question costs, two builds in turns (a b b a), each on its own copy of a finished index.
// usage: node ask-cost.mjs <repo> <index a> <build a> <index b> <build b> <questions> <symbol>...
import { withServer } from '../../../../../eval-suite/workbench.mjs';
const [repo, stateA, a, stateB, b, n, ...symbols] = process.argv.slice(2);
for (const [name, build, state] of [['a', a, stateA], ['b', b, stateB], ['b', b, stateB], ['a', a, stateA]]) {
  await withServer({ build, repo, state }, async ({ ask }) => {
    const first = await ask('mast_callers', { symbol: symbols[0] });
    const ms = [];
    let text = 0;
    for (let i = 0; i < Number(n); i++) { const r = await ask('mast_callers', { symbol: symbols[i % symbols.length], limit: 5 }); if (r.failed) throw new Error(r.text); ms.push(r.ms); text += r.text.length; }
    ms.sort((x, y) => x - y);
    console.log(`${name}  first ${first.ms} ms  median ${ms[ms.length >> 1]} ms  p95 ${ms[Math.floor(ms.length * 0.95)]} ms  (${ms.length} questions, ${text} characters)`);
  });
}
