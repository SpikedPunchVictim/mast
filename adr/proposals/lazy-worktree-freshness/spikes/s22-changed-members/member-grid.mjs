// The grid of s21, with members of classes and interfaces added, removed, renamed and made static, and more ways to reach one.
// usage: member-grid.mjs <mast> [part of parts, as 0/4]
// One module whose declarations lean on each other, one file for each way of reaching them, and edits to one
// declaration at a time. After each edit an incremental run is compared with a full index.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, appendFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
const [mast, slice = '0/1'] = process.argv.slice(2); const [part, parts] = slice.split('/').map(Number);
const Database = createRequire(join(mast, 'package.json'))('better-sqlite3');
const T = 'export class A { run(): void {} other(): void {} }\nexport class B { run(): void {} other(): void {} }\n';
const M = `import { A, B } from './t.js';
class Hidden { run(): void {} deep(): A { return null as never; } }
type Alias = A;
type Pick2 = Alias;
interface Shape { item: A; get(): A; nested: { inner: A } }
export interface Wide extends Shape { extra: A }
export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }
export class Child extends Box { more(): A { return this.open(); } }
export class Gen<X> { val: X = null as never; get(): X { return this.val; } }
function helper(): Alias { return null as never; }
function factory() { return new Box(); }
export function viaAlias(): Pick2 { return null as never; }
export function viaHelper() { return helper(); }
export function viaFactory() { return factory(); }
export function genBox(): Gen<A> { return new Gen<A>(); }
export function pass<X extends Box>(x: X): X { return x; }
export function shape(): Shape { return null as never; }
const inner = new Box();
export const shared = inner;
export const made = factory();
export const table = { one: new A(), two: viaAlias, box: inner };
export namespace Ns { export function f(): A { return null as never; } export const c = new A(); }
export enum Kind { x, y }
export type Fn = () => A;
export const fn: Fn = null as never;
export default helper;
`;
const users = ["import {viaAlias} from './m.js';|viaAlias().run()", "import {viaHelper} from './m.js';|viaHelper().run()", "import {viaFactory} from './m.js';|viaFactory().open().run()", "import {viaFactory} from './m.js';|viaFactory().hid().deep().run()",
  "import {Box} from './m.js';|new Box().field.run()", "import {Box} from './m.js';|Box.of().open().run()", "import {Child} from './m.js';|new Child().open().run()", "import {Child} from './m.js';|new Child().more().other()", "import {Child} from './m.js';|new Child().field.run()",
  "import {genBox} from './m.js';|genBox().get().run()", "import {genBox} from './m.js';|genBox().val.run()", "import {pass,Child} from './m.js';|pass(new Child()).open().run()", "import {shape} from './m.js';|shape().item.run()", "import {shape} from './m.js';|shape().get().run()", "import {shape} from './m.js';|shape().nested.inner.run()",
  "import type {Wide} from './m.js';|(null as unknown as Wide).item.run()", "import {shared} from './m.js';|shared.open().run()", "import {made} from './m.js';|made.hid().run()", "import {table} from './m.js';|table.one.run()", "import {table} from './m.js';|table.two().run()", "import {table} from './m.js';|table.box.open().run()",
  "import {Ns} from './m.js';|Ns.f().run()", "import {Ns} from './m.js';|Ns.c.run()", "import {fn} from './m.js';|fn().run()", "import helper from './m.js';|helper().run()", "import * as m from './m.js';|m.shared.open().run()", "import * as m from './m.js';|m.viaFactory().field.other()", "import {viaFactory} from './barrel.js';|viaFactory().open().run()", "import {shared} from './barrel.js';|shared.hid().run()"];
users.push(
  "import {Box} from './m.js';|const { open, field } = new Box(); open().run(); field.run()", "import {Box} from './m.js';|const o = { ...new Box() }; o.field.run()",
  "import {Box} from './m.js';|new Box()['open']().run()", "import {Box} from './m.js';|const k = 'open' as const; new Box()[k]().run()",
  "import {Box} from './m.js';|(null as unknown as Readonly<Box>).open().run()", "import {Box} from './m.js';|(null as unknown as Pick<Box, 'open'>).open().run()",
  "import {Box} from './m.js';|(null as unknown as ReturnType<Box['open']>).run()", "import {Box} from './m.js';|new Box()?.open?.().run()",
  "import {Box} from './m.js';|const b: Partial<Box> = new Box(); b.field!.run()", "import {Box, Child} from './m.js';|const x: Box | Child = new Child(); x.open().run()",
  "import type {Shape, Wide} from './m.js';|const s = null as unknown as Wide; s.get().run(); s.extra.run()", "import * as m from './m.js';|new m.Box().open().run(); m.Box.of().field.run()",
  "import {Box as Q} from './m.js';|new Q().open().run(); Q.of()", "import {Box} from './barrel.js';|new Box().open(); Box.of().open().run()");
const files = { 't.ts': T, 'barrel.ts': "export * from './m.js';\n" };
users.forEach((u, i) => { const [head, body] = u.split('|'); files[`u${String(i).padStart(2, '0')}.ts`] = `${head}\nexport function go${i}(): void { ${body}; }\n`; });
files['quiet.ts'] = "import {Box} from './m.js';\nexport class Quiet extends Box {}\nexport class Quieter extends Quiet {}\nexport const quiet = new Quieter();\nexport function quietly() { return quiet; }\nexport type Held = { box: Quiet };\n";
files['loud.ts'] = "import {quiet, quietly, Quieter} from './quiet.js';\nimport type {Held} from './quiet.js';\nexport function l1(): void { quiet.open().run(); }\nexport function l2(): void { quietly().field.run(); }\nexport function l3(h: Held): void { h.box.open().run(); }\nexport function l4(): void { Quieter.of().open().run(); }\n";
files['impl.ts'] = "import type {Shape, Wide} from './m.js';\nimport {A} from './t.js';\nexport class Impl implements Wide { item = new A(); extra = new A(); nested = { inner: new A() }; get(): A { return this.item; } }\nexport function viaImpl(w: Wide): void { w.get().run(); new Impl().get().run(); }\n";
files['sub.ts'] = "import {Box, Gen} from './m.js';\nimport {A} from './t.js';\nexport class Far extends Box { x(): void { this.open().run(); this.field.other(); } }\nexport class G2 extends Gen<A> {}\nexport const far = new Far();\n";
files['subuser.ts'] = "import {far, G2} from './sub.js';\nexport function gs(): void { far.open().run(); far.field.run(); far.hid().run(); new G2().get().run(); }\nexport function param(f: typeof far): void { f.open().other(); }\n";
// Every line of the module in turn: its first A becomes B, its last one does, it is removed, a member goes, or a Box becomes a Child.
const edits = []; const lines = M.split('\n');
lines.forEach((line, i) => { if (i === 0 || line === '') return; const put = (what, l) => { if (l !== line) edits.push([`${what} | ${line.slice(0, 60)}`, [...lines.slice(0, i), ...(l === null ? [] : [l]), ...lines.slice(i + 1)].join('\n')]); };
  put('first A to B', line.replace(/\bA\b/, 'B')); put('last A to B', line.replace(/\bA\b(?!.*\bA\b)/, 'B')); put('removed', null); put('Alias to B', line.replace(/\b(Alias|Pick2)\b(?=\s*[;{])/, 'B'));
  put('Box to Child', line.replace(/\bnew Box\b/, 'new Child')); put('factory to other', line.replace(/\binner\b(?!:)/, 'made')); put('renamed', line.replace(/\b(open|get|field|item|of|hid|deep|val|more)\b/, '$1X')); put('parent gone', line.replace(/ extends (Shape|Box)\b/, '')); put('unexported', line.replace(/^export (?!default)/, '')); put('any', line.replace(/\): \w+(<A>)? \{/, '): any {')); });
const dump = (at) => { const db = new Database(join(at, 'graph.db'), { readonly: true }); const S = (c) => `(SELECT path FROM files WHERE id=${c}.file_id)||':'||${c}.name||'@'||${c}.line`;
  const rows = [db.prepare(`SELECT ${S('a')}||' '||e.edge_type||' '||${S('b')}||' '||COALESCE(e.resolution,'')||' '||COALESCE(e.one_of,'') r FROM edges e JOIN symbols a ON a.id=e.from_id JOIN symbols b ON b.id=e.to_id ORDER BY r`),
    db.prepare(`SELECT (SELECT path FROM files WHERE id=c.from_file_id)||' reads '||${S('b')} r FROM chain_reads c JOIN symbols b ON b.id=c.to_id ORDER BY r`),
    db.prepare(`SELECT ${S('a')}||' member '||m.member||' '||${S('b')} r FROM member_types m JOIN symbols a ON a.id=m.owner_id JOIN symbols b ON b.id=m.type_id ORDER BY r`),
    db.prepare(`SELECT (SELECT path FROM files WHERE id=c.file_id)||' const '||c.name||' '||COALESCE(${S('b')},'-') r FROM constant_types c LEFT JOIN symbols b ON b.id=c.type_id ORDER BY r`)].flatMap((s) => s.all().map((x) => x.r)); db.close(); return rows; };
edits.length = 0;
const swap = (name, from, to) => { if (!M.includes(from)) throw new Error(from); edits.push([name, M.replace(from, to)]); };
for (const [cls, member, text] of [['Box', 'open', 'open(): A { return this.field; }'], ['Box', 'hid', 'hid(): Hidden { return this.p; }'], ['Box', 'of', 'static of(): Box { return new Box(); }'], ['Box', 'field', 'field: A = null as never;'],
  ['Child', 'more', 'more(): A { return this.open(); }'], ['Gen', 'get', 'get(): X { return this.val; }'], ['Gen', 'val', 'val: X = null as never;'], ['Hidden', 'run', 'run(): void {}'], ['Shape', 'get', 'get(): A;'], ['Shape', 'item', 'item: A;'], ['Wide', 'extra', 'extra: A']]) {
  const at = M.indexOf(`${cls === 'Hidden' ? 'class Hidden' : cls === 'Shape' ? 'interface Shape' : cls} `.trim() + (cls === 'Gen' ? '<X>' : '')); const here = M.indexOf(text, at);
  const put = (what, to) => edits.push([`${cls}.${member} ${what}`, M.slice(0, here) + to + M.slice(here + text.length)]);
  put('removed', ''); put('renamed', text.replace(member, `${member}2`)); put('retyped', text.replace(/: (A|X|Box|Hidden|void)/, ': B'));
  if (cls === 'Box' || cls === 'Gen') { put('static flipped', text.startsWith('static ') ? text.slice(7) : `static ${text}`); put('private', `private ${text}`); }
  if (/^\w+\(\)/.test(text) && !['Shape'].includes(cls)) { put('made a field', text.replace(/^(\w+)\(\): (\w+) \{(.*)\}$/, '$1 = (): $2 => {$3};')); put('made a getter', `get ${text}`); }
}
swap('Child overrides open', 'more(): A', 'open(): B { return null as never; } more(): A'); swap('Child overrides field', 'more(): A', 'field: B = null as never; more(): A'); swap('Child static of', 'more(): A', 'static of(): Child { return new Child(); } more(): A');
swap('Box constructor', 'static of()', 'constructor() {} static of()'); swap('Box constructor field', 'static of()', 'constructor(public extra: A = null as never) {} static of()'); swap('Box index signature', 'static of()', '[k: string]: unknown; static of()');
swap('Box run added', 'static of()', 'run(): void {} static of()'); swap('Ns member added', 'export const c = new A();', 'export const c = new A(); export class Box { open(): B { return null as never; } }'); swap('Ns.f gone', 'export function f(): A { return null as never; }', '');
swap('second interface body', 'export enum Kind', 'export interface Box { late(): A }\nexport enum Kind'); swap('Kind.x gone', '{ x, y }', '{ y }');
const cli = (...a) => /re_resolved: (\d+)/.exec(execFileSync(process.execPath, [join(mast, 'dist/cli/index.js'), 'index', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))?.[1] ?? '0';
let wrong = 0, relinked = 0, ran = 0;
for (const [i, [name, text]] of edits.entries()) {
  if (i % parts !== part) continue; ran++;
  const dir = mkdtempSync(join(tmpdir(), 'grid-')); mkdirSync(join(dir, 'src')); const w = (p, t) => writeFileSync(join(dir, 'src', p), t); writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const [p, t] of Object.entries(files)) w(p, t);
  // Forwards from the module as it is, and back to it.
  w('m.ts', M); cli(dir, '--state-dir', join(dir, '.i'));
  for (const [way, now, full] of [['there', text, '.f'], ['back', M, '.g']]) {
    w('m.ts', now); const n = Number(cli(dir, '--incremental', '--state-dir', join(dir, '.i'))); cli(dir, '--state-dir', join(dir, full)); relinked += n;
    const a = dump(join(dir, '.i')), b = dump(join(dir, full));
    if (JSON.stringify(a) !== JSON.stringify(b)) { wrong++; console.log('WRONG', way, n, name, '\n   only incremental', a.filter((x) => !b.includes(x)).slice(0, 4), '\n   only full', b.filter((x) => !a.includes(x)).slice(0, 4)); }
  }
  rmSync(dir, { recursive: true, force: true });
}
console.log('edits', ran, 'of', edits.length, 'each there and back; wrong', wrong, '; files linked again', relinked);
