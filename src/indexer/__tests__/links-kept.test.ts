import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../graph/db.js';
import { countPendingEdgeRepairs, listPendingEdgeRepairs } from '../../graph/importer-repair.js';
import { checkAndRefreshIfStale } from '../../mcp/staleness.js';
import { runIndex } from '../index.js';
import { configFor, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// The links into a file that is written again are kept when nothing other files
// can see of it has changed (X-21 in adr/proposals/lazy-worktree-freshness).
//
// The danger is a link kept that is no longer right, which nothing would report.
// So most of what follows are edits made to cause one. In each, `m.ts` changes,
// `user.ts` calls into or through it, and the index has to end up equal to a full one.
// ---------------------------------------------------------------------------

const TYPES = {
  'src/t.ts': 'export class A { run(): void {} }\nexport class B { run(): void {} }\nexport class C extends A {}\n',
  'src/u.ts': 'export class A { run(): void {} }\n',
};

type Rewrite = (before: string) => string;

const SWAPPED: readonly (readonly [name: string, before: string, edit: Rewrite, user: string])[] = [
  [`inferred return in body`, "import {A,B} from './t.js';\nexport function make() { return new A(); }\n", (s) => s.replace('new A', 'new B'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  [`inferred return, second return added`, "import {A,B} from './t.js';\nexport function make(x) { return new A(); }\n", (s) => s.replace('return', 'if (x) return new B(); return'), "import {make} from './m.js';\nexport function go(){ make(1).run(); }\n"],
  [`return through a local`, "import {A,B} from './t.js';\nexport function make() { const v = new A(); return v; }\n", (s) => s.replace('new A', 'new B'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  [`import now from another module`, "import {A} from './t.js';\nexport function make(): A { return new A(); }\n", (s) => s.replace('./t', './u'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  [`import alias swapped`, "import {A as X, B as Y} from './t.js';\nexport function make(): X { return null as never; }\nexport const y: Y = null as never;\n", (s) => s.replace('A as X, B as Y', 'B as X, A as Y'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  [`constant initializer`, "import {A,B} from './t.js';\nexport const it = new A();\n", (s) => s.replace('new A', 'new B'), "import {it} from './m.js';\nexport function go(){ it.run(); }\n"],
  [`field initializer`, "import {A,B} from './t.js';\nexport class M { f = new A(); }\n", (s) => s.replace('new A', 'new B'), "import {M} from './m.js';\nexport function go(m: M){ m.f.run(); }\n"],
  [`field set in constructor`, "import {A,B} from './t.js';\nexport class M { f; constructor(){ this.f = new A(); } }\n", (s) => s.replace('new A', 'new B'), "import {M} from './m.js';\nexport function go(m: M){ m.f.run(); }\n"],
  [`getter body`, "import {A,B} from './t.js';\nexport class M { get f() { return new A(); } }\n", (s) => s.replace('new A', 'new B'), "import {M} from './m.js';\nexport function go(m: M){ m.f.run(); }\n"],
  [`factory object`, "import {A,B} from './t.js';\nexport function api(){ return { a: new A() }; }\nexport const o = { h(){ return new A(); } };\n", (s) => s.replaceAll('new A', 'new B'), "import {api,o} from './m.js';\nexport function go(){ api().a.run(); o.h().run(); }\n"],
  [`overloads reordered`, "import {A,B} from './t.js';\nexport function make(x: 1): A;\nexport function make(x: 2): B;\nexport function make(x: any): any { return x; }\n", (s) => { const l = s.split('\n'); return [l[0], l[2], l[1], ...l.slice(3)].join('\n'); }, "import {make} from './m.js';\nexport function go(){ make(1).run(); }\n"],
  [`function moved above another`, "export function a(){}\nexport function b(){ a(); }\n", () => "export function b(){ a(); }\n\n\nexport function a(){}\n", "import {a,b} from './m.js';\nexport function go(){ a(); b(); }\n"],
  [`private type alias`, "import {A,B} from './t.js';\ntype T = A;\nexport function make(): T { return null as never; }\n", (s) => s.replace('= A', '= B'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  [`private helper return`, "import {A,B} from './t.js';\nfunction h(){ return new A(); }\nexport function make(){ return h(); }\n", (s) => s.replace('new A', 'new B'), "import {make} from './m.js';\nexport function go(){ make().run(); }\n"],
  [`callback parameter`, "import {A,B} from './t.js';\nexport function each(f: (a: A) => void){ f(new A()); }\n", (s) => s.replace('(a: A)', '(a: B)'), "import {each} from './m.js';\nexport function go(){ each((a) => a.run()); }\n"],
  [`emitted event payload`, "import {A,B} from './t.js';\nimport {EventEmitter} from 'node:events';\nexport class M extends EventEmitter { go(){ this.emit('x', new A()); } }\n", (s) => s.replace('new A', 'new B'), "import {M} from './m.js';\nexport function go(m: M){ m.on('x', (a) => a.run()); }\n"],
  [`new export shadows star`, "export * from './t.js';\nexport function z(){}\n", (s) => s + "export class A { run(): void {} }\n", "import {A} from './m.js';\nexport function go(a: A){ a.run(); }\n"],
  [`default moves`, "export function a(){}\nfunction b(){}\nexport default a;\n", (s) => s.replace('default a', 'default b'), "import d from './m.js';\nexport function go(){ d(); }\n"],
  [`named re-export repointed`, "export { A } from './t.js';\n", (s) => s.replace('./t', './u'), "import {A} from './m.js';\nexport function go(a: A){ a.run(); }\n"],
  [`local then exported list`, "import {A,B} from './t.js';\nconst v = new A();\nexport { v as w };\n", (s) => s.replace('new A', 'new B'), "import {w} from './m.js';\nexport function go(){ w.run(); }\n"],
  [`added: import now satisfied`, "export function a(){}\n", (s) => s + 'export function b(){}\n', "import {a,b} from './m.js';\nexport function go(){ a(); b(); }\n"],
  [`added: override in a subclass`, "import {A} from './t.js';\nexport class M extends A { other(): void {} }\n", (s) => s.replace('other()', 'run(): void {} other()'), "import {M} from './m.js';\nexport function go(m: M){ m.run(); m.other(); }\n"],
  [`added: override, caller by new`, "import {A} from './t.js';\nexport class M extends A { }\n", (s) => s.replace('{ }', '{ run(): void {} }'), "import {M} from './m.js';\nexport function go(){ new M().run(); }\n"],
  [`added: member that was missing`, "export class M { x(): void {} }\n", (s) => s.replace('x()', 'y(): void {} x()'), "import {M} from './m.js';\nexport function go(m: M){ m.x(); m.y(); }\n"],
  [`added: parent class`, "import {A} from './t.js';\nexport class M { x(): void {} }\n", (s) => s.replace('class M', 'class M extends A'), "import {M} from './m.js';\nexport function go(m: M){ m.x(); m.run(); }\n"],
  [`added: overload of a function`, "export function f(x: 1): void;\nexport function f(x: any): void {}\n", (s) => 'export function f(x: 2): void;\n' + s, "import {f} from './m.js';\nexport function go(){ f(1); }\n"],
  [`added: value beside a type`, "export interface F { run(): void }\nexport function a(){}\n", (s) => s + 'export const F = { run(): void {} };\n', "import {F,a} from './m.js';\nexport function go(f: F){ a(); f.run(); F.run(); }\n"],
  [`added: static of same name`, "export class M { run(): void {} }\n", (s) => s.replace('run()', 'static run(): void {} run()'), "import {M} from './m.js';\nexport function go(m: M){ m.run(); M.run(); }\n"],
  [`added: star re-export`, "export function a(){}\n", (s) => s + "export * from './t.js';\n", "import {a,A} from './m.js';\nexport function go(x: A){ a(); x.run(); }\n"],
  [`added: second star, ambiguous`, "export * from './t.js';\nexport function a(){}\n", (s) => s + "export * from './u.js';\n", "import {a,A} from './m.js';\nexport function go(x: A){ a(); x.run(); }\n"],
  [`added: named re-export`, "export function a(){}\n", (s) => s + "export { A } from './t.js';\n", "import {a,A} from './m.js';\nexport function go(x: A){ a(); x.run(); }\n"],
  [`added: default export`, "export function a(){}\n", (s) => s + 'export default a;\n', "import d, {a} from './m.js';\nexport function go(){ a(); d(); }\n"],
  [`added: namespace use of new export`, "export function a(){}\n", (s) => s + 'export function b(){}\n', "import * as m from './m.js';\nexport function go(){ m.a(); m.b(); }\n"],
  [`added: interface merges`, "export interface F { x(): void }\n", (s) => s + 'export interface F { y(): void }\n', "import {F} from './m.js';\nexport function go(f: F){ f.x(); f.y(); }\n"],
  [`added: field of a type`, "import {A} from './t.js';\nexport class M { x(): void {} }\n", (s) => s.replace('x()', 'f: A; x()'), "import {M} from './m.js';\nexport function go(m: M){ m.x(); m.f.run(); }\n"],
  [`added: implements`, "import {A} from './t.js';\nexport class M { run(): void {} }\n", (s) => s.replace('class M', 'class M implements A'), "import {M} from './m.js';\nexport function go(m: M){ m.run(); }\n"],
  [`added: local shadows an import`, "import {A} from './t.js';\nexport function f(x: A){ x.run(); }\n", (s) => s.replace("import {A} from './t.js';\n", 'class A { run(): void {} }\n'), "import {f} from './m.js';\nexport function go(){ f(null as never); }\n"],
  [`parent expression`, "import {A,B} from './t.js';\nconst P = A;\nexport class M extends P {}\n", (s) => s.replace('= A', '= B'), "import {M} from './m.js';\nexport function go(m: M){ m.run(); }\n"],
];

describe('the links into a file that is written again', () => {
  let dir: string;

  beforeEach(() => { dir = makeProject('links-kept'); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it.each(SWAPPED)('are those of a full index after an edit: %s', async (_name, before, edit, user) => {
    expect(edit(before)).not.toBe(before);
    writeFiles(dir, { ...TYPES, 'src/m.ts': before, 'src/user.ts': user });
    await indexFull(dir);
    editFile(dir, 'src/m.ts', edit(before));

    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });

  describe('when only a body changed', () => {
    const CALLERS = {
      'src/barrel.ts': `export * from './m.js';\nexport { Box as Crate } from './m.js';\n`,
      'src/direct.ts': `import { fn, Box } from './m.js';\nexport class Sub extends Box {}\nexport function direct(): void { fn(); new Box().open().close(); }\n`,
      'src/through.ts': `import { fn, Crate } from './barrel.js';\nexport function through(c: Crate): void { fn(); c.open().close(); }\n`,
    };
    const m = (body: string): string => `// ${body}\nexport class Lid { close(): void {} }\nexport class Box { open(): Lid { ${body}; return new Lid(); } }\nexport function fn(): void { ${body}; }\n`;
    let db: Db;

    beforeEach(async () => {
      writeFiles(dir, { ...CALLERS, 'src/m.ts': m('one') });
      await indexFull(dir);
      editFile(dir, 'src/m.ts', `// moved down\n${m('two')}`);
      db = openDatabase(configFor(dir).resolved_state_dir);
    });
    afterEach(async () => { await db.destroy(); });

    it('are kept by an index run, which links no other file again', async () => {
      const result = await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });

      expect({ linkedAgain: result.filesReResolved, waiting: await countPendingEdgeRepairs(db) }).toEqual({ linkedAgain: 0, waiting: 0 });
      await expectGraphEqualsFullIndex(dir);
    });

    it('are kept by the refresh of one file for a question', async () => {
      const { mtime } = await db.selectFrom('files').select('mtime').where('path', '=', 'src/m.ts').executeTakeFirstOrThrow();

      const result = await checkAndRefreshIfStale(db, configFor(dir), 'src/m.ts', mtime);

      expect({ ...result, waiting: await countPendingEdgeRepairs(db) }).toEqual({ refreshed: true, busy: false, waiting: 0 });
      await expectGraphEqualsFullIndex(dir);
    });

    it('are made again when the index was written before faces were stored', async () => {
      await db.deleteFrom('file_faces').where('file_id', 'in', db.selectFrom('files').select('id').where('path', '=', 'src/m.ts')).execute();

      const result = await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });

      expect(result.filesReResolved).toBe(1);
      expect(await listPendingEdgeRepairs(db)).toEqual(['src/direct.ts', 'src/through.ts']);
      await indexIncremental(dir);
      await expectGraphEqualsFullIndex(dir);
    });

    it('are made again when the stored face is laid out as it was before it held names', async () => {
      // As long as two entries of today, which name nothing the file declares.
      await db.updateTable('file_faces').set({ face: '0123456789ab'.repeat(3) }).where('file_id', 'in', db.selectFrom('files').select('id').where('path', '=', 'src/m.ts')).execute();

      const result = await runIndex(configFor(dir), { incremental: true });

      expect(result.filesReResolved).toBe(3);
    });

    it('are kept when the files that hold them are written in the same run', async () => {
      editFile(dir, 'src/direct.ts', CALLERS['src/direct.ts'].replace('fn(); new', 'new'));
      editFile(dir, 'src/barrel.ts', `export { fn, Box as Crate } from './m.js';\n`);

      await indexIncremental(dir);

      await expectGraphEqualsFullIndex(dir);
    });
  });

  // The barrel is written again and shows others the same text, while what stands behind it changes.
  describe.each([
    ['a star', `export * from './late';\n`],
    ['a name', `export { fn } from './late';\n`],
    ['a star of a star', `export * from './mid.js';\n`],
    ['an import passed on', `import { fn } from './late';\nexport { fn };\n`],
  ])('through a barrel with %s, written in the same run', (_kind, passes) => {
    const barrel = (body: string): string => `${passes}export function own(): void { ${body}; }\n`;
    const LATE = 'export function fn(): void {}\nexport class K { go(): void {} }\n';

    it.each<[string, Readonly<Record<string, string>>, (at: string) => void]>([
      ['appears', {}, (at) => { writeFiles(at, { 'src/late.ts': LATE }); }],
      ['is deleted', { 'src/late.ts': LATE }, (at) => { rmSync(`${at}/src/late.ts`); }],
      ['gives way to another', { 'src/late.ts': LATE, 'src/late/index.ts': LATE }, (at) => { rmSync(`${at}/src/late.ts`); }],
      ['is put in front of another', { 'src/late/index.ts': LATE }, (at) => { writeFiles(at, { 'src/late.ts': LATE }); }],
      ['loses the name', { 'src/late.ts': LATE }, (at) => { editFile(at, 'src/late.ts', 'export class K {}\n'); }],
    ])('are those of a full index when the file behind it %s', async (_what, files, change) => {
      writeFiles(dir, {
        ...files,
        'src/mid.ts': `export * from './late';\n`,
        'src/barrel.ts': barrel('one'),
        'src/top.ts': `export * from './barrel.js';\n`,
        'src/user.ts': `import { fn, own } from './barrel.js';\nexport function go(): void { fn(); own(); }\n`,
        'src/far.ts': `import { fn, own } from './top.js';\nexport function far(): void { fn(); own(); }\n`,
      });
      await indexFull(dir);
      change(dir);
      editFile(dir, 'src/barrel.ts', barrel('two'));

      await indexIncremental(dir);

      await expectGraphEqualsFullIndex(dir);
    });
  });

  it('do not make a later edit link every user again, after a run stopped before it linked the file', async () => {
    const users = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/user${String(i)}.ts`, `import { M } from './m.js';\nexport class U${String(i)} { m: M = new M(); go(): void { this.m.f.run(); } }\n`]));
    const m = (body: string): string => `import { A } from './t.js';\nexport class M { f: A = new A(); go(): void { ${body}; } }\n`;
    writeFiles(dir, { ...TYPES, 'src/m.ts': m('one'), ...users });
    await indexFull(dir);
    editFile(dir, 'src/m.ts', m('two'));
    const giveWay = new AbortController();
    giveWay.abort();
    const { unfinished } = await runIndex(configFor(dir), { incremental: true, giveWay: giveWay.signal });
    if (unfinished === undefined) throw new Error('the run was not stopped');
    editFile(dir, 'src/u.ts', 'export class A { run(): void { void 0; } }\n');

    const result = await runIndex(configFor(dir), { incremental: true, resume: unfinished });

    expect(result.filesReResolved).toBe(1);
    await expectGraphEqualsFullIndex(dir);
  });
});
