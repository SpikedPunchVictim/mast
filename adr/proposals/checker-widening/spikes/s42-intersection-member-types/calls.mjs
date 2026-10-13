import fs from 'node:fs';
const c = JSON.parse(fs.readFileSync(process.argv[2])).items['edge: POTENTIAL_CALL'];
const short = (x) => (typeof x === 'string' ? x : JSON.stringify(x)).replace(/src\/(types|use)\.ts:/g, '');
for (const k of ['agree', 'wrong', 'lacks', 'extra', 'unjudged']) for (const x of c[k]) console.log(k.padEnd(6), short(x));
