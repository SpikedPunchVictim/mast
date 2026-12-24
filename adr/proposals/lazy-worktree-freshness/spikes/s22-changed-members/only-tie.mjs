// usage: only-tie.mjs <built mast> [part of parts, as 0/4]
// Files whose only tie to a class is one call of a member. While the member is missing they hold no link at all, so
// only the rule under test can find them when it comes back. Each edit is compared with a full index.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
const [mast, slice = '0/1'] = process.argv.slice(2); const [part, parts] = slice.split('/').map(Number);
const Database = createRequire(join(mast, 'package.json'))('better-sqlite3');
const M = `export class A { run(): void {} }
export class B { run(): void {} }
export class Box { pick(): A { return new A(); } open(): void {} hid(): void {} static of(): void {} }
export class Child extends Box { more(): void {} }
export interface Shape { get(): void }
export interface Wide extends Shape { extra(): void }
export class Gen<X> { val(): void {} }
`;
const files = { 'barrel.ts': "export * from './m.js';\n", 'quiet.ts': "import {Box} from './m.js';\nexport class Quiet extends Box {}\n", 'quieter.ts': "import {Quiet} from './quiet.js';\nexport class Quieter extends Quiet {}\n" };
const user = (name, cls, from, call) => { files[`${name}.ts`] = `import {${cls}} from './${from}.js';\nexport function ${name}(x: ${cls}${cls === 'Gen' ? '<string>' : ''}): void { ${call}; }\n`; };
[['Box', 'open'], ['Box', 'hid'], ['Child', 'open'], ['Child', 'more'], ['Shape', 'get'], ['Wide', 'get'], ['Wide', 'extra'], ['Gen', 'val'], ['Box', 'late'], ['Child', 'late']].forEach(([cls, member], i) => { for (const from of ['m', 'barrel']) user(`${from}${i}`, cls, from, `x.${member}()`); });
user('low1', 'Quiet', 'quiet', 'x.open()'); user('low2', 'Quieter', 'quieter', 'x.open()'); user('low3', 'Quieter', 'quieter', 'x.late()'); user('stat1', 'Box', 'm', 'Box.of()'); user('stat2', 'Child', 'm', 'Child.of()'); user('stat3', 'Quieter', 'quieter', 'Quieter.of()');
files['own.ts'] = "import {Quieter} from './quieter.js';\nexport class Own extends Quieter { go(): void { this.open(); this.late(); } }\n";
// A member under another name in a file between: the last file never writes the name of the member.
files['between.ts'] = `import {Box, Child, Gen} from './m.js';
import {Quieter} from './quieter.js';
const box = new Box(); export const low = new Quieter();
export const bn = box.open.bind(box); export const ref = box.open; export const { open: taken } = box; export const st = Box.of; export const table = { a: box.open, b: () => box.open(), c: box };
export function wrap() { return low.pick(); } export function handed() { return box.pick(); } export const viaArrow = () => box.pick(); export const kept = box.pick(); export const gen = new Gen<Box>();
export class Holder { inner = box.pick(); get it() { return box.pick(); } give() { return low.pick(); } static made = new Child().pick(); }
`;
['bn()', 'ref()', 'taken()', 'st()', 'table.a()', 'table.b()', 'table.c.hid()', 'wrap().run()', 'handed().run()', 'viaArrow().run()', 'kept.run()', 'low.pick().run()', 'gen.val()', 'new Holder().inner.run()', 'new Holder().it.run()', 'new Holder().give().run()', 'Holder.made.run()'].forEach((call, i) => {
  const name = /(?:new )?(\w+)/.exec(call)[1]; files[`via${i}.ts`] = `import {${name}} from './between.js';\nexport function via${i}(): void { ${call}; }\n`; });
// The bound constant under yet another name: renamed on export, passed on by a barrel, as a default, through a namespace.
files['renames.ts'] = "import {bn} from './between.js';\nexport { bn as other };\n"; files['passes.ts'] = "export { bn as third } from './between.js';\nexport * as all from './between.js';\n"; files['dflt.ts'] = "import {Box} from './m.js';\nconst box = new Box(); const d = box.open.bind(box);\nexport default d;\n"; files['lowbind.ts'] = "import {Quieter} from './quieter.js';\nconst q = new Quieter(); export const lb = q.open.bind(q); export const lh = q.hid.bind(q);\n"; files['rebind.ts'] = "import {bn} from './between.js';\nexport const again = bn; export const again2 = bn.bind(null);\n";
[["{other}", './renames.js', 'other()'], ["{third}", './passes.js', 'third()'], ["{all}", './passes.js', 'all.bn()'], ["z", './dflt.js', 'z()'], ["* as ns", './between.js', 'ns.bn()'], ["{bn as y}", './between.js', 'y()'], ["{lb}", './lowbind.js', 'lb()'], ["{lh}", './lowbind.js', 'lh()'], ["{again}", './rebind.js', 'again()'], ["{again2}", './rebind.js', 'again2()']].forEach(([what, from, call], i) => { files[`bound${i}.ts`] = `import ${what} from '${from}';\nexport function bound${i}(): void { ${call}; }\n`; });
files['waits.ts'] = "import {Box} from './m.js';\nexport async function waits(x: Box): Promise<void> { (await x).hid(); }\nexport async function waits2(): Promise<void> { const y = await new Box(); y.pick().run(); }\n";
files['again.ts'] = "import {wrap, kept} from './between.js';\nexport const twice = wrap(); export function thrice() { return kept; }\n"; files['end.ts'] = "import {twice, thrice} from './again.js';\nexport function end1(): void { twice.run(); }\nexport function end2(): void { thrice().run(); }\n";
const edits = [['then added', 'pick()', 'then(): void {} pick()'], ['pick', 'pick(): A { return new A(); } ', ''], ['pick retyped', 'pick(): A { return new A(); }', 'pick(): B { return new B(); }'], ['pick renamed', 'pick()', 'pick2()'], ['pick overridden', 'more()', 'pick(): B { return new B(); } more()'], ['pick static', 'pick()', 'static pick()'], ['pick a field', 'pick(): A { return new A(); }', 'pick = (): A => new A();'], ['pick a getter', 'pick()', 'get pick()'], ['A.run', 'A { run(): void {} }', 'A { }'], ['pick overridden below', 'export class Gen', 'export class Mid extends Box { pick(): B { return new B(); } }\nexport class Gen'], ['open', 'open(): void {} hid', 'hid'], ['hid', ' hid(): void {}', ''], ['of', ' static of(): void {}', ''], ['more', ' more(): void {}', ''], ['get', ' get(): void ', ' '], ['extra', ' extra(): void ', ' '], ['val', ' val(): void {}', ''],
  ['late added', 'static of', 'late(): void {} static of'], ['late as a field', 'static of', 'late = (): void => {}; static of'], ['open overridden', 'more()', 'open(): void {} more()'], ['open static', 'open()', 'static open()'], ['of not static', 'static of', 'of'], ['constructor added', 'open()', 'constructor() {} open()']];
const links = (state) => { const db = new Database(join(state, 'graph.db'), { readonly: true }); const r = db.prepare("SELECT f.path p, a.name||' '||e.edge_type||' '||g.path||':'||b.name l FROM edges e JOIN symbols a ON a.id=e.from_id JOIN files f ON f.id=a.file_id JOIN symbols b ON b.id=e.to_id JOIN files g ON g.id=b.file_id WHERE e.edge_type='POTENTIAL_CALL' ORDER BY 1,2").all(); db.close(); return r; };
const index = (...a) => execFileSync(process.execPath, [join(mast, 'dist/cli/index.js'), 'index', ...a], { stdio: 'ignore' });
let wrong = 0, needed = 0;
for (const [i, [name, from, to]] of edits.entries()) {
  if (i % parts !== part) continue;
  if (M.split(from).length !== 2) throw new Error(`"${from}" is not there exactly once`);
  const dir = mkdtempSync(join(tmpdir(), 'tie-')); mkdirSync(join(dir, 'src')); const w = (p, t) => writeFileSync(join(dir, 'src', p), t); writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const [p, t] of Object.entries(files)) w(p, t);
  w('m.ts', M); index(dir, '--state-dir', join(dir, '.i')); let before = links(join(dir, '.i'));
  for (const [way, text] of [['there', M.replace(from, to)], ['back', M]]) {
    w('m.ts', text); index(dir, '--incremental', '--state-dir', join(dir, '.i')); index(dir, '--state-dir', join(dir, `.${way}`));
    const now = links(join(dir, '.i')), full = links(join(dir, `.${way}`));
    if (JSON.stringify(now) !== JSON.stringify(full)) { wrong++; console.log('WRONG', way, name, full.filter((x) => !now.some((y) => y.p === x.p && y.l === x.l)).slice(0, 4), now.filter((x) => !full.some((y) => y.p === x.p && y.l === x.l)).slice(0, 4)); }
    // Unchanged files with no call link before that a full index says have one now.
    needed += new Set(full.filter((x) => x.p !== 'src/m.ts' && !before.some((y) => y.p === x.p)).map((x) => x.p)).size; before = now;
  }
  rmSync(dir, { recursive: true, force: true });
}
console.log('edits', edits.length, 'each there and back; wrong', wrong, '; files that went from no call link to one', needed);
