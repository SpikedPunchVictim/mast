// usage: klattack.mjs <mast>  Edits a file others call through; compares an incremental run with a full index.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, dirname } from 'node:path'; import { createRequire } from 'node:module';
const mast = process.argv[2]; const { runIndex } = await import(join(mast, 'dist/indexer/index.js')); const { resolveConfig } = await import(join(mast, 'dist/store/config.js')).catch(() => ({}));
import { execFileSync } from 'node:child_process';
const Database = createRequire(join(mast, 'package.json'))('better-sqlite3');
const T = { 't.ts': 'export class A { run(): void {} }\nexport class B { run(): void {} }\nexport class C extends A {}\n', 'u.ts': 'export class A { run(): void {} }\n' };
const cases = {
  'inferred return in body': ["import {A,B} from './t.js';\nexport function make() { return new A(); }\n", (s) => s.replace('new A', 'new B'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  'inferred return, second return added': ["import {A,B} from './t.js';\nexport function make(x) { return new A(); }\n", (s) => s.replace('return', 'if (x) return new B(); return'), "import {make} from './m.js';\nexport function go(){ make(1).run(); }\n"],
  'return through a local': ["import {A,B} from './t.js';\nexport function make() { const v = new A(); return v; }\n", (s) => s.replace('new A', 'new B'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  'import now from another module': ["import {A} from './t.js';\nexport function make(): A { return new A(); }\n", (s) => s.replace('./t', './u'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  'import alias swapped': ["import {A as X, B as Y} from './t.js';\nexport function make(): X { return null as never; }\nexport const y: Y = null as never;\n", (s) => s.replace('A as X, B as Y', 'B as X, A as Y'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  'constant initializer': ["import {A,B} from './t.js';\nexport const it = new A();\n", (s) => s.replace('new A', 'new B'), "import {it} from './m.js';\nexport function go(){ it.run(); }\n"],
  'field initializer': ["import {A,B} from './t.js';\nexport class M { f = new A(); }\n", (s) => s.replace('new A', 'new B'), "import {M} from './m.js';\nexport function go(m: M){ m.f.run(); }\n"],
  'field set in constructor': ["import {A,B} from './t.js';\nexport class M { f; constructor(){ this.f = new A(); } }\n", (s) => s.replace('new A', 'new B'), "import {M} from './m.js';\nexport function go(m: M){ m.f.run(); }\n"],
  'getter body': ["import {A,B} from './t.js';\nexport class M { get f() { return new A(); } }\n", (s) => s.replace('new A', 'new B'), "import {M} from './m.js';\nexport function go(m: M){ m.f.run(); }\n"],
  'factory object': ["import {A,B} from './t.js';\nexport function api(){ return { a: new A() }; }\nexport const o = { h(){ return new A(); } };\n", (s) => s.replaceAll('new A', 'new B'), "import {api,o} from './m.js';\nexport function go(){ api().a.run(); o.h().run(); }\n"],
  'overloads reordered': ["import {A,B} from './t.js';\nexport function make(x: 1): A;\nexport function make(x: 2): B;\nexport function make(x: any): any { return x; }\n", (s) => { const l = s.split('\n'); return [l[0], l[2], l[1], ...l.slice(3)].join('\n'); }, "import {make} from './m.js';\nexport function go(){ make(1).run(); }\n"],
  'function moved above another': ["export function a(){}\nexport function b(){ a(); }\n", () => "export function b(){ a(); }\n\n\nexport function a(){}\n", "import {a,b} from './m.js';\nexport function go(){ a(); b(); }\n"],
  'private type alias': ["import {A,B} from './t.js';\ntype T = A;\nexport function make(): T { return null as never; }\n", (s) => s.replace('= A', '= B'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  'private helper return': ["import {A,B} from './t.js';\nfunction h(){ return new A(); }\nexport function make(){ return h(); }\n", (s) => s.replace('new A', 'new B'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  'callback parameter': ["import {A,B} from './t.js';\nexport function each(f: (a: A) => void){ f(new A()); }\n", (s) => s.replace('(a: A)', '(a: B)'), "import {each} from './m.js';\nexport function go(){ each((a) => a.run()); }\n"],
  'emitted event payload': ["import {A,B} from './t.js';\nimport {EventEmitter} from 'node:events';\nexport class M extends EventEmitter { go(){ this.emit('x', new A()); } }\n", (s) => s.replace('new A', 'new B'), "import {M} from './m.js';\nexport function go(m: M){ m.on('x', (a) => a.run()); }\n"],
  'new export shadows star': ["export * from './t.js';\nexport function z(){}\n", (s) => s + "export class A { run(): void {} }\n", "import {A} from './m.js';\nexport function go(a: A){ a.run(); }\n"],
  'default moves': ["export function a(){}\nfunction b(){}\nexport default a;\n", (s) => s.replace('default a', 'default b'), "import d from './m.js';\nexport function go(){ d(); }\n"],
  'named re-export repointed': ["export { A } from './t.js';\n", (s) => s.replace('./t', './u'), "import {A} from './m.js';\nexport function go(a: A){ a.run(); }\n"],
  'local then exported list': ["import {A,B} from './t.js';\nconst v = new A();\nexport { v as w };\n", (s) => s.replace('new A', 'new B'), "import {w} from './m.js';\nexport function go(){ w.run(); }\n"],
  'added: import now satisfied': ["export function a(){}\n", (s) => s + 'export function b(){}\n', "import {a,b} from './m.js';\nexport function go(){ a(); b(); }\n"],
  'added: override in a subclass': ["import {A} from './t.js';\nexport class M extends A { other(): void {} }\n", (s) => s.replace('other()', 'run(): void {} other()'), "import {M} from './m.js';\nexport function go(m: M){ m.run(); m.other(); }\n"],
  'added: override, caller by new': ["import {A} from './t.js';\nexport class M extends A { }\n", (s) => s.replace('{ }', '{ run(): void {} }'), "import {M} from './m.js';\nexport function go(){ new M().run(); }\n"],
  'added: member that was missing': ["export class M { x(): void {} }\n", (s) => s.replace('x()', 'y(): void {} x()'), "import {M} from './m.js';\nexport function go(m: M){ m.x(); m.y(); }\n"],
  'added: parent class': ["import {A} from './t.js';\nexport class M { x(): void {} }\n", (s) => s.replace('class M', 'class M extends A'), "import {M} from './m.js';\nexport function go(m: M){ m.x(); m.run(); }\n"],
  'added: overload of a function': ["export function f(x: 1): void;\nexport function f(x: any): void {}\n", (s) => 'export function f(x: 2): void;\n' + s, "import {f} from './m.js';\nexport function go(){ f(1); }\n"],
  'added: value beside a type': ["export interface F { run(): void }\nexport function a(){}\n", (s) => s + 'export const F = { run(): void {} };\n', "import {F,a} from './m.js';\nexport function go(f: F){ a(); f.run(); F.run(); }\n"],
  'added: static of same name': ["export class M { run(): void {} }\n", (s) => s.replace('run()', 'static run(): void {} run()'), "import {M} from './m.js';\nexport function go(m: M){ m.run(); M.run(); }\n"],
  'added: star re-export': ["export function a(){}\n", (s) => s + "export * from './t.js';\n", "import {a,A} from './m.js';\nexport function go(x: A){ a(); x.run(); }\n"],
  'added: second star, ambiguous': ["export * from './t.js';\nexport function a(){}\n", (s) => s + "export * from './u.js';\n", "import {a,A} from './m.js';\nexport function go(x: A){ a(); x.run(); }\n"],
  'added: named re-export': ["export function a(){}\n", (s) => s + "export { A } from './t.js';\n", "import {a,A} from './m.js';\nexport function go(x: A){ a(); x.run(); }\n"],
  'added: default export': ["export function a(){}\n", (s) => s + 'export default a;\n', "import d, {a} from './m.js';\nexport function go(){ a(); d(); }\n"],
  'added: namespace use of new export': ["export function a(){}\n", (s) => s + 'export function b(){}\n', "import * as m from './m.js';\nexport function go(){ m.a(); m.b(); }\n"],
  'added: interface merges': ["export interface F { x(): void }\n", (s) => s + 'export interface F { y(): void }\n', "import {F} from './m.js';\nexport function go(f: F){ f.x(); f.y(); }\n"],
  'added: field of a type': ["import {A} from './t.js';\nexport class M { x(): void {} }\n", (s) => s.replace('x()', 'f: A; x()'), "import {M} from './m.js';\nexport function go(m: M){ m.x(); m.f.run(); }\n"],
  'added: implements': ["import {A} from './t.js';\nexport class M { run(): void {} }\n", (s) => s.replace('class M', 'class M implements A'), "import {M} from './m.js';\nexport function go(m: M){ m.run(); }\n"],
  'added: local shadows an import': ["import {A} from './t.js';\nexport function f(x: A){ x.run(); }\n", (s) => s.replace("import {A} from './t.js';\n", 'class A { run(): void {} }\n'), "import {f} from './m.js';\nexport function go(){ f(null as never); }\n"],
  'parent expression': ["import {A,B} from './t.js';\nconst P = A;\nexport class M extends P {}\n", (s) => s.replace('= A', '= B'), "import {M} from './m.js';\nexport function go(m: M){ m.run(); }\n"],
};
const q = (dir) => { const db = new Database(join(dir, 'graph.db'), { readonly: true }); const S = (c) => `(SELECT path FROM files WHERE id=${c}.file_id)||':'||${c}.name||'@'||${c}.line`; const rows = db.prepare(`SELECT ${S('a')}||' '||e.edge_type||' '||${S('b')}||' '||COALESCE(e.resolution,'')||COALESCE(e.call_line,'') r FROM edges e JOIN symbols a ON a.id=e.from_id JOIN symbols b ON b.id=e.to_id ORDER BY 1`).all().map((r) => r.r); const face = db.prepare("SELECT 1 FROM edge_repair_pending").all().length; db.close(); return [rows, face]; };
let bad = 0;
const run = (args) => execFileSync(process.execPath, [join(mast, 'dist/cli/index.js'), 'index', ...args], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
for (const [name, [m, edit, user]] of Object.entries(cases)) {
  const dir = mkdtempSync(join(tmpdir(), 'kla-')); const w = (p, t) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), t); };
  for (const [p, t] of Object.entries(T)) w('src/' + p, t); w('src/m.ts', m); w('src/user.ts', user); w('package.json', '{"type":"module"}');
  run([dir, '--state-dir', join(dir, '.i')]); const [before] = q(join(dir, '.i'));
  w('src/m.ts', edit(m)); const out = run([dir, '--incremental', '--state-dir', join(dir, '.i')]); run([dir, '--state-dir', join(dir, '.f')]);
  const [a] = q(join(dir, '.i')), [b] = q(join(dir, '.f')); const same = JSON.stringify(a) === JSON.stringify(b); if (!same) bad++;
  const user1 = (r) => r.filter((x) => x.startsWith('src/user') && /CALL/.test(x)).join(); console.log(same ? 'equal ' : 'WRONG ', name.padEnd(38), user1(before) === user1(b) ? 'answer unchanged' : 'answer changed  ', /re_resolved: \d+/.exec(out)?.[0] ?? 're_resolved: 0');
  if (!same) console.log('   only incremental', a.filter((x) => !b.includes(x)), '\n   only full', b.filter((x) => !a.includes(x)));
  rmSync(dir, { recursive: true, force: true });
}
console.log('wrong', bad, 'of', Object.keys(cases).length);
