import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runIndex } from '../index.js';
import { configFor, dumpGraph, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// When one declaration of a file changes, only the files that use it are linked
// again (X-22 in adr/proposals/lazy-worktree-freshness). A user that was missed
// keeps a link that is no longer right, and nothing would report it.
//
// Users are missed when they reach a declaration by a way nobody thought of. So
// one module here has declarations that lean on each other, there is a file for
// each way of reaching them, and every line of the module is changed in turn.
// ---------------------------------------------------------------------------

const TYPES = 'export class A { run(): void {} other(): void {} }\nexport class B { run(): void {} other(): void {} }\n';

const MODULE = `import { A, B } from './t.js';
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

/** What each user imports, and what it does with it. */
const USERS: readonly (readonly [string, string])[] = [
  [`import {viaAlias} from './m.js';`, `viaAlias().run()`],
  [`import {viaHelper} from './m.js';`, `viaHelper().run()`],
  [`import {viaFactory} from './m.js';`, `viaFactory().open().run()`],
  [`import {viaFactory} from './m.js';`, `viaFactory().hid().deep().run()`],
  [`import {Box} from './m.js';`, `new Box().field.run()`],
  [`import {Box} from './m.js';`, `Box.of().open().run()`],
  [`import {Child} from './m.js';`, `new Child().open().run()`],
  [`import {Child} from './m.js';`, `new Child().more().other()`],
  [`import {Child} from './m.js';`, `new Child().field.run()`],
  [`import {genBox} from './m.js';`, `genBox().get().run()`],
  [`import {genBox} from './m.js';`, `genBox().val.run()`],
  [`import {pass,Child} from './m.js';`, `pass(new Child()).open().run()`],
  [`import {shape} from './m.js';`, `shape().item.run()`],
  [`import {shape} from './m.js';`, `shape().get().run()`],
  [`import {shape} from './m.js';`, `shape().nested.inner.run()`],
  [`import type {Wide} from './m.js';`, `(null as unknown as Wide).item.run()`],
  [`import {shared} from './m.js';`, `shared.open().run()`],
  [`import {made} from './m.js';`, `made.hid().run()`],
  [`import {table} from './m.js';`, `table.one.run()`],
  [`import {table} from './m.js';`, `table.two().run()`],
  [`import {table} from './m.js';`, `table.box.open().run()`],
  [`import {Ns} from './m.js';`, `Ns.f().run()`],
  [`import {Ns} from './m.js';`, `Ns.c.run()`],
  [`import {fn} from './m.js';`, `fn().run()`],
  [`import helper from './m.js';`, `helper().run()`],
  [`import * as m from './m.js';`, `m.shared.open().run()`],
  [`import * as m from './m.js';`, `m.viaFactory().field.other()`],
  [`import {viaFactory} from './barrel.js';`, `viaFactory().open().run()`],
  [`import {shared} from './barrel.js';`, `shared.hid().run()`],
];

const FILES: Readonly<Record<string, string>> = {
  'src/t.ts': TYPES,
  'src/m.ts': MODULE,
  'src/barrel.ts': `export * from './m.js';\n`,
  'src/sub.ts': `import {Box, Gen} from './m.js';
import {A} from './t.js';
export class Far extends Box { x(): void { this.open().run(); this.field.other(); } }
export class G2 extends Gen<A> {}
export const far = new Far();
`,
  'src/subuser.ts': `import {far, G2} from './sub.js';
export function gs(): void { far.open().run(); far.field.run(); far.hid().run(); new G2().get().run(); }
export function param(f: typeof far): void { f.open().other(); }
`,
  ...Object.fromEntries(USERS.map(([head, body], i) => [`src/u${String(i)}.ts`, `${head}\nexport function go${String(i)}(): void { ${body}; }\n`])),
};

/** Each is made to every line it changes. */
const CHANGES: Readonly<Record<string, (line: string) => string>> = {
  'the first A is B': (line) => line.replace(/\bA\b/, 'B'),
  'the last A is B': (line) => line.replace(/\bA\b(?!.*\bA\b)/, 'B'),
  'the line is gone': () => '',
  'an alias is B': (line) => line.replace(/\b(Alias|Pick2)\b(?=\s*[;{])/, 'B'),
  'a Box made is a Child': (line) => line.replace(/\bnew Box\b/, 'new Child'),
  'another constant': (line) => line.replace(/\binner\b(?!:)/, 'made'),
  'a member is renamed': (line) => line.replace(/\b(open|get|field|item|of|hid|deep|val|more)\b/, '$1X'),
  'the parent is gone': (line) => line.replace(/ extends (Shape|Box)\b/, ''),
  'no longer exported': (line) => line.replace(/^export (?!default)/, ''),
  'it returns any': (line) => line.replace(/\): \w+(<A>)? \{/, '): any {'),
};

const LINES = MODULE.split('\n');
const EDITS = LINES.flatMap((line, at) =>
  at === 0 || line === ''
    ? []
    : Object.entries(CHANGES)
        .map(([what, change]) => ({ what, line: line.slice(0, 50), changed: change(line), at }))
        .filter(({ changed }) => changed !== line)
        .map(({ what, line: shown, changed }) => ({ what, line: shown, text: [...LINES.slice(0, at), changed, ...LINES.slice(at + 1)].join('\n') })),
);

describe('the files linked again when one declaration changes', () => {
  let dir: string;

  beforeEach(async () => {
    dir = makeProject('changed-declaration');
    writeFiles(dir, FILES);
    await indexFull(dir);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it.each(EDITS)('leave the links of a full index: $what in $line, and back', async ({ text }) => {
    editFile(dir, 'src/m.ts', text);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);

    editFile(dir, 'src/m.ts', MODULE);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });
});

describe('the files not linked again', () => {
  const text = 'export function one(): number { return 1; }\nexport class Two { a(): number { return 1; } b(): number { return 1; } }\n';
  let dir: string;

  beforeEach(async () => {
    dir = makeProject('changed-declaration-few');
    writeFiles(dir, {
      'src/m.ts': text,
      'src/one.ts': `import { one } from './m.js';\nexport function useOne(): void { one(); }\n`,
      'src/a.ts': `import { Two } from './m.js';\nexport function useA(two: Two): void { two.a(); }\n`,
      'src/b.ts': `import { Two } from './m.js';\nexport function useB(two: Two): void { two.b(); }\n`,
    });
    await indexFull(dir);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it.each([
    { changed: 'a function', from: 'one(): number', to: 'one(): string', linkedAgain: 1 },
    { changed: 'a member', from: 'a(): number', to: 'a(): string', linkedAgain: 1 },
    { changed: 'a class', from: 'class Two', to: 'abstract class Two', linkedAgain: 2 },
  ])('are the ones that use something else, when $changed changes', async ({ from, to, linkedAgain }) => {
    editFile(dir, 'src/m.ts', text.replace(from, to));

    const result = await runIndex(configFor(dir), { incremental: true });

    expect(result.filesReResolved).toBe(linkedAgain);
    await expectGraphEqualsFullIndex(dir);
  });

  it('leave a link to what changed out of the index until the file that held it is linked again', async () => {
    editFile(dir, 'src/m.ts', text.replace('one(): number', 'one(): string'));

    await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });

    const { edges } = await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
    expect(edges).toEqual(['POTENTIAL_CALL src/a.ts:useA -> src/m.ts:Two.a', 'POTENTIAL_CALL src/b.ts:useB -> src/m.ts:Two.b']);
  });
});
