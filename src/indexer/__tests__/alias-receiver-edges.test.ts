import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { editFile, expectEdges, expectGraphEqualsFullIndex, expectStoredEdges, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A receiver typed with a type alias, or with an interface that extends one:
// the member called is looked for in what the alias is made of, in the order
// it is written, which is where the compiler finds it (s20, s21).
// ---------------------------------------------------------------------------

const TYPES = `export interface Base { getNode(): string; shared(): void }
export interface Extra { more(): void; shared(): void }
export type Plain = Base;
export type Both = Base & Extra;
export type Chain = Both;
export type Wrapped = Readonly<Base>;
export type WithLiteral = Base & { own(): void; getNode(): string };
export type LiteralFirst = { getNode(): string } & Base;
export type Keyed<K extends keyof Base> = Base & { [P in K]: NonNullable<Base[P]> };
export interface Sub extends Keyed<'getNode'> { sub(): void }
export interface Two extends Extra, Base { two(): void }
namespace Fns { export type Get = { getParam(n: string): string } }
export type Ctx = Fns.Get & Base;
export type MappedFirst = { [P in 'getNode']: () => string } & Base;
export type Picked = Pick<Extra, 'more'>;
export type PickedFirst = Picked & Base;
export type Loop = Loop2;
export type Loop2 = Loop & Base;
export type Open<T> = T & Base;
`;

describe('a call on a receiver typed with a type alias', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('alias-receiver-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reaches the member of what the alias names, through an alias of an alias and a wrapper', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Plain, Chain, Wrapped, Loop } from './types.js';
export function plain(this: Plain): void { this.getNode(); }
export function chain(x: Chain): void { x.more(); }
export function wrapped(x: Wrapped): void { x.getNode(); }
export function loop(x: Loop): void { x.getNode(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:chain -> src/types.ts:Extra.more',
        'POTENTIAL_CALL src/use.ts:loop -> src/types.ts:Base.getNode',
        'POTENTIAL_CALL src/use.ts:plain -> src/types.ts:Base.getNode',
        'POTENTIAL_CALL src/use.ts:wrapped -> src/types.ts:Base.getNode',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads an intersection, and an interface that extends two, by the first of them that declares the member', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Both, Two } from './types.js';
export function both(this: Both): void { this.getNode(); this.more(); this.shared(); }
export function two(this: Two): void { this.shared(); this.getNode(); this.two(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:both -> src/types.ts:Base.getNode',
        'POTENTIAL_CALL src/use.ts:both -> src/types.ts:Base.shared',
        'POTENTIAL_CALL src/use.ts:both -> src/types.ts:Extra.more',
        'POTENTIAL_CALL src/use.ts:two -> src/types.ts:Base.getNode',
        'POTENTIAL_CALL src/use.ts:two -> src/types.ts:Extra.shared',
        'POTENTIAL_CALL src/use.ts:two -> src/types.ts:Two.two',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reaches through an interface that extends a generic alias of an intersection with a mapped type', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Sub } from './types.js';
export function sub(this: Sub): void { this.getNode(); this.sub(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:sub -> src/types.ts:Base.getNode',
        'POTENTIAL_CALL src/use.ts:sub -> src/types.ts:Sub.sub',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge for a member an object type in the alias declares, and reads past an object type that does not', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { WithLiteral, LiteralFirst, Ctx } from './types.js';
export function withLiteral(this: WithLiteral): void { this.getNode(); this.own(); this.shared(); }
export function literalFirst(this: LiteralFirst): void { this.getNode(); this.shared(); }
export function ctx(y: Ctx): void { y.getNode(); y.getParam('a'); }
`,
    });

    // The compiler has \`withLiteral > Base.getNode\` too: the object type comes after
    // \`Base\`. Where it comes is not stored, so the member has no edge either way.
    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:ctx -> src/types.ts:Base.getNode',
        'POTENTIAL_CALL src/use.ts:literalFirst -> src/types.ts:Base.shared',
        'POTENTIAL_CALL src/use.ts:withLiteral -> src/types.ts:Base.shared',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge past a part of the alias it cannot read', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { MappedFirst, PickedFirst, Open } from './types.js';
import type { Outside } from 'not-indexed';
import type { Base } from './types.js';
type OutsideFirst = Outside & Base;
interface OutsideParent extends Outside, Base {}
export function mapped(this: MappedFirst): void { this.getNode(); this.shared(); }
export function outside(this: OutsideFirst): void { this.getNode(); }
export function picked(this: PickedFirst): void { this.shared(); }
export function open(this: Open<{ getNode(): number }>): void { this.getNode(); }
export function outsideParent(this: OutsideParent): void { this.getNode(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  // A parent that is not the receiver's own: the row between has nothing above it
  // that was read, and the member may be declared there (review of s22).
  it('stores no edge past a row above the receiver whose own parent was not read', async () => {
    writeFiles(dir, {
      'src/types.ts': `export interface Base { getNode(): string }\nexport interface Third { getNode(): string }\n`,
      'src/use.ts': `import type { Outside } from 'not-indexed';
import { OutsideK } from 'not-indexed';
import type { Base, Third } from './types.js';
interface B extends Outside {}
interface A extends B, Third {}
class KB extends OutsideK {}
interface KA extends KB, Third {}
namespace Fns { export type Get = { getNode(): string } }
interface NB extends Fns.Get, Base {}
interface NA extends NB, Third {}
interface PB extends Pick<Base, 'getNode'> {}
interface PA extends PB, Third {}
type TB = Outside;
type TA = TB & Third;
type NT = NB & Third;
function mixin<T>(t: T): T { return t; }
class MB extends mixin(OutsideK) {}
interface MA extends MB, Third {}
export function a(this: A): void { this.getNode(); }
export function ka(this: KA): void { this.getNode(); }
export function na(this: NA): void { this.getNode(); }
export function pa(this: PA): void { this.getNode(); }
export function ta(this: TA): void { this.getNode(); }
export function nt(this: NT): void { this.getNode(); }
export function ma(this: MA): void { this.getNode(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  // An alias has no static side, and `extends` in a class names a value.
  it('does not read an alias for a call on the value of the same name', async () => {
    writeFiles(dir, {
      'src/k.ts': `export class Real { static create(): Real { return new Real(); } run(): void {} static helper(): void {} }\nexport class Other { run(): void {} }\n`,
      'src/x.ts': `import { Real, Other } from './k.js';
export const Foo = { create(): number { return 1; }, run(): void {} };
export type Foo = Real;
export function mk(): typeof Other { return Other; }
export const Mixed = mk();
export type Mixed = Real & Other;
`,
      'src/use.ts': `import { Foo, Mixed } from './x.js';
export function s1(): void { Foo.create(); }
export class C extends Mixed {
  f(): void { this.run(); super.run(); }
  static g(): void { this.create(); super.helper(); }
}
export function s2(): void { C.create(); }
`,
    });

    // The one edge is `new Real()` in `Real.create`.
    await expectEdges(dir, ['POTENTIAL_CALL src/k.ts:Real.create -> src/k.ts:Real'], ['POTENTIAL_CALL']);
  });

  // The caller imports the alias and not the file that says what it is made of.
  it.each([
    { name: 'names another type', mid: `import type { Extra } from './a-base.js';\nexport type Mid = Extra;\n`, after: ['POTENTIAL_CALL src/z-use.ts:use -> src/a-base.ts:Extra.shared'] },
    { name: 'becomes a union', mid: `import type { Base, Extra } from './a-base.js';\nexport type Mid = Base | Extra;\n`, after: [
      'POTENTIAL_CALL (one of 2) src/z-use.ts:use -> src/a-base.ts:Base.shared',
      'POTENTIAL_CALL (one of 2) src/z-use.ts:use -> src/a-base.ts:Extra.shared',
    ] },
    { name: 'gains an object type that declares the member', mid: `import type { Base } from './a-base.js';\nexport type Mid = Base & { shared(): void };\n`, after: [] },
  ])('follows the alias when a type it is made of $name in an incremental run', async ({ mid, after }) => {
    writeFiles(dir, {
      'src/a-base.ts': `export interface Base { shared(): void }\nexport interface Extra { shared(): void }\n`,
      'src/m-mid.ts': `import type { Base } from './a-base.js';\nexport type Mid = Base;\n`,
      'src/n-ctx.ts': `import type { Mid } from './m-mid.js';\nexport type Ctx = Mid & { own(): void };\n`,
      'src/z-use.ts': `import type { Ctx } from './n-ctx.js';\nexport function use(this: Ctx): void { this.shared(); }\n`,
    });
    await expectEdges(dir, ['POTENTIAL_CALL src/z-use.ts:use -> src/a-base.ts:Base.shared'], ['POTENTIAL_CALL']);

    editFile(dir, 'src/m-mid.ts', mid);
    await indexIncremental(dir);

    await expectStoredEdges(dir, after, ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });

  // The order of a row's parents is the order they are written, and a parent
  // placed in a later run must not come after one placed in an earlier run.
  it('reads the first parent first when its file is added in an incremental run, and stops again when it is deleted', async () => {
    writeFiles(dir, {
      'src/b-second.ts': `export interface Second { shared(): void }\n`,
      'src/m-both.ts': `import type { First } from './a-first.js';\nimport type { Second } from './b-second.js';\nexport interface Both extends First, Second {}\nexport type AliasBoth = First & Second;\n`,
      'src/z-use.ts': `import type { AliasBoth, Both } from './m-both.js';\nexport function use(this: Both): void { this.shared(); }\nexport function useAlias(this: AliasBoth): void { this.shared(); }\n`,
    });
    await expectEdges(dir, [], ['POTENTIAL_CALL']);

    writeFiles(dir, { 'src/a-first.ts': `export interface First { shared(): void }\n` });
    await indexIncremental(dir);

    await expectStoredEdges(dir, [
      'POTENTIAL_CALL src/z-use.ts:use -> src/a-first.ts:First.shared',
      'POTENTIAL_CALL src/z-use.ts:useAlias -> src/a-first.ts:First.shared',
    ], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);

    rmSync(`${dir}/src/a-first.ts`);
    await indexIncremental(dir);

    await expectStoredEdges(dir, [], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });
});
