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
  [`import {Box} from './m.js';`, `const { open, field } = new Box(); open().run(); field.run()`],
  [`import {Box} from './m.js';`, `const o = { ...new Box() }; o.field.run()`],
  [`import {Box} from './m.js';`, `new Box()['open']().run()`],
  [`import {Box} from './m.js';`, `const k = 'open' as const; new Box()[k]().run()`],
  [`import {Box} from './m.js';`, `(null as unknown as Readonly<Box>).open().run()`],
  [`import {Box} from './m.js';`, `(null as unknown as Pick<Box, 'open'>).open().run()`],
  [`import {Box} from './m.js';`, `(null as unknown as ReturnType<Box['open']>).run()`],
  [`import {Box} from './m.js';`, `new Box()?.open?.().run()`],
  [`import {Box} from './m.js';`, `const b: Partial<Box> = new Box(); b.field!.run()`],
  [`import {Box, Child} from './m.js';`, `const x: Box | Child = new Child(); x.open().run()`],
  [`import type {Shape, Wide} from './m.js';`, `const s = null as unknown as Wide; s.get().run(); s.extra.run()`],
  [`import * as m from './m.js';`, `new m.Box().open().run(); m.Box.of().field.run()`],
  [`import {Box as Q} from './m.js';`, `new Q().open().run(); Q.of()`],
  [`import {Box} from './barrel.js';`, `new Box().open(); Box.of().open().run()`],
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

/** Members added, removed, renamed or made something else: the line of the module, and what it becomes. */
const MEMBER_EDITS: readonly (readonly [what: string, line: number, becomes: string])[] = [
  ['Box.open removed', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden();  hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.open renamed', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open2(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.open retyped', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): B { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.open static flipped', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); static open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.open private', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); private open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.open made a field', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open = (): A => { return this.field; }; hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.open made a getter', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); get open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.hid removed', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; }  static of(): Box { return new Box(); } }`],
  ['Box.hid renamed', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid2(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.hid retyped', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): B { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.hid static flipped', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } static hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.hid private', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } private hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.hid made a field', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid = (): Hidden => { return this.p; }; static of(): Box { return new Box(); } }`],
  ['Box.hid made a getter', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } get hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.of removed', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; }  }`],
  ['Box.of renamed', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } static of2(): Box { return new Box(); } }`],
  ['Box.of retyped', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): B { return new Box(); } }`],
  ['Box.of static flipped', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } of(): Box { return new Box(); } }`],
  ['Box.of private', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } private static of(): Box { return new Box(); } }`],
  ['Box.field removed', 6, `export class Box {  private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.field renamed', 6, `export class Box { field2: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.field retyped', 6, `export class Box { field: B = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.field static flipped', 6, `export class Box { static field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Box.field private', 6, `export class Box { private field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } static of(): Box { return new Box(); } }`],
  ['Child.more removed', 7, `export class Child extends Box {  }`],
  ['Child.more renamed', 7, `export class Child extends Box { more2(): A { return this.open(); } }`],
  ['Child.more retyped', 7, `export class Child extends Box { more(): B { return this.open(); } }`],
  ['Child.more made a field', 7, `export class Child extends Box { more = (): A => { return this.open(); }; }`],
  ['Child.more made a getter', 7, `export class Child extends Box { get more(): A { return this.open(); } }`],
  ['Gen.get removed', 8, `export class Gen<X> { val: X = null as never;  }`],
  ['Gen.get renamed', 8, `export class Gen<X> { val: X = null as never; get2(): X { return this.val; } }`],
  ['Gen.get retyped', 8, `export class Gen<X> { val: X = null as never; get(): B { return this.val; } }`],
  ['Gen.get static flipped', 8, `export class Gen<X> { val: X = null as never; static get(): X { return this.val; } }`],
  ['Gen.get private', 8, `export class Gen<X> { val: X = null as never; private get(): X { return this.val; } }`],
  ['Gen.get made a field', 8, `export class Gen<X> { val: X = null as never; get = (): X => { return this.val; }; }`],
  ['Gen.get made a getter', 8, `export class Gen<X> { val: X = null as never; get get(): X { return this.val; } }`],
  ['Gen.val removed', 8, `export class Gen<X> {  get(): X { return this.val; } }`],
  ['Gen.val renamed', 8, `export class Gen<X> { val2: X = null as never; get(): X { return this.val; } }`],
  ['Gen.val retyped', 8, `export class Gen<X> { val: B = null as never; get(): X { return this.val; } }`],
  ['Gen.val static flipped', 8, `export class Gen<X> { static val: X = null as never; get(): X { return this.val; } }`],
  ['Gen.val private', 8, `export class Gen<X> { private val: X = null as never; get(): X { return this.val; } }`],
  ['Hidden.run removed', 1, `class Hidden {  deep(): A { return null as never; } }`],
  ['Hidden.run renamed', 1, `class Hidden { run2(): void {} deep(): A { return null as never; } }`],
  ['Hidden.run retyped', 1, `class Hidden { run(): B {} deep(): A { return null as never; } }`],
  ['Hidden.run made a field', 1, `class Hidden { run = (): void => {}; deep(): A { return null as never; } }`],
  ['Hidden.run made a getter', 1, `class Hidden { get run(): void {} deep(): A { return null as never; } }`],
  ['Shape.get removed', 4, `interface Shape { item: A;  nested: { inner: A } }`],
  ['Shape.get renamed', 4, `interface Shape { item: A; get2(): A; nested: { inner: A } }`],
  ['Shape.get retyped', 4, `interface Shape { item: A; get(): B; nested: { inner: A } }`],
  ['Shape.item removed', 4, `interface Shape {  get(): A; nested: { inner: A } }`],
  ['Shape.item renamed', 4, `interface Shape { item2: A; get(): A; nested: { inner: A } }`],
  ['Shape.item retyped', 4, `interface Shape { item: B; get(): A; nested: { inner: A } }`],
  ['Wide.extra removed', 5, `export interface Wide extends Shape {  }`],
  ['Wide.extra renamed', 5, `export interface Wide extends Shape { extra2: A }`],
  ['Wide.extra retyped', 5, `export interface Wide extends Shape { extra: B }`],
  ['Child overrides open', 7, `export class Child extends Box { open(): B { return null as never; } more(): A { return this.open(); } }`],
  ['Child overrides field', 7, `export class Child extends Box { field: B = null as never; more(): A { return this.open(); } }`],
  ['Child static of', 7, `export class Child extends Box { static of(): Child { return new Child(); } more(): A { return this.open(); } }`],
  ['Box constructor', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } constructor() {} static of(): Box { return new Box(); } }`],
  ['Box constructor field', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } constructor(public extra: A = null as never) {} static of(): Box { return new Box(); } }`],
  ['Box index signature', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } [k: string]: unknown; static of(): Box { return new Box(); } }`],
  ['Box run added', 6, `export class Box { field: A = null as never; private p: Hidden = new Hidden(); open(): A { return this.field; } hid(): Hidden { return this.p; } run(): void {} static of(): Box { return new Box(); } }`],
  ['Ns member added', 21, `export namespace Ns { export function f(): A { return null as never; } export const c = new A(); export class Box { open(): B { return null as never; } } }`],
  ['Ns.f gone', 21, `export namespace Ns {  export const c = new A(); }`],
  ['second interface body', 22, `export interface Box { late(): A }
export enum Kind { x, y }`],
  ['Kind.x gone', 22, `export enum Kind { y }`],
];

describe('the files linked again when one declaration changes', () => {
  let dir: string;

  beforeEach(async () => {
    dir = makeProject('changed-declaration');
    writeFiles(dir, FILES);
    await indexFull(dir);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it.each(MEMBER_EDITS)('leave the links of a full index: %s, and back', async (_what, line, becomes) => {
    editFile(dir, 'src/m.ts', [...LINES.slice(0, line), becomes, ...LINES.slice(line + 1)].join('\n'));
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);

    editFile(dir, 'src/m.ts', MODULE);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });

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
