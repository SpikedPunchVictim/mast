import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { editFile, expectEdges, expectGraphEqualsFullIndex, expectStoredEdges, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A receiver declared with a union of two or more types: the call has an edge
// when every member of the union leads to the same declaration of the method,
// and none otherwise (s23: 791 of 805 such sites on n8n are of the first kind).
// ---------------------------------------------------------------------------

const TYPES = `export interface Base { getNode(): string }
export interface Exec extends Base { run(): void; own(): void }
export interface Load extends Base { load(): void; own(): void }
export class Alone { getNode(): string { return ''; } }
export type Ctx = Exec | Load;
export type Maybe = Exec | Load | undefined;
export type WithAlone = Exec | Alone;
`;
const HOOK = `import type { Base, Ctx } from './types.js';
export interface Hook extends Base { hook(): void }
export type Wide = Ctx | Hook;
`;

describe('a call on a receiver declared with a union', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('union-receiver-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores one edge when every member written in the annotation leads to the same declaration', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/hook.ts': HOOK,
      'src/use.ts': `import type { Exec, Load } from './types.js';
import type { Hook } from './hook.js';
export function onThis(this: Exec | Load): void { this.getNode(); }
export function onParam(c: Exec | Load | null): void { c?.getNode(); }
export function twoFiles(this: Exec | Hook): void { this.getNode(); }
export function three(c: (Exec | Load) | Hook | undefined): void { c?.getNode(); }
export class Holder {
  constructor(private readonly ctx: Exec | Load) {}
  viaField(): void { this.ctx.getNode(); }
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/use.ts:Holder.viaField -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL src/use.ts:onParam -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL src/use.ts:onThis -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL src/use.ts:three -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL src/use.ts:twoFiles -> src/types.ts:Base.getNode',
    ], ['POTENTIAL_CALL']);
  });

  it('stores one edge when the union is behind a type alias, or an alias of one', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/hook.ts': HOOK,
      'src/use.ts': `import type { Ctx, Maybe } from './types.js';
import type { Wide } from './hook.js';
export function alias(this: Ctx): void { this.getNode(); }
export function maybe(c: Maybe): void { c?.getNode(); }
export function wide(this: Wide): void { this.getNode(); }
export function aliasAndName(this: Ctx | Wide): void { this.getNode(); }
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/use.ts:alias -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL src/use.ts:aliasAndName -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL src/use.ts:maybe -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL src/use.ts:wide -> src/types.ts:Base.getNode',
    ], ['POTENTIAL_CALL']);
  });

  // A union of two declarations has an edge to each: `union-several-edges.test.ts`.
  it('stores no edge when a member of the union leads to no declaration', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Alone, Ctx, Exec, Load } from './types.js';
import type { Outside } from 'not-indexed';
type Local = Exec | Outside;
type WithObject = Exec | { getNode(): string };
export function oneLacks(this: Exec | Load): void { this.run(); }
export function oneLacksAlias(this: Ctx): void { this.run(); }
export function outside(this: Exec | Outside): void { this.getNode(); }
export function outsideAlias(this: Local): void { this.getNode(); }
export function objectType(this: Exec | { getNode(): string }): void { this.getNode(); }
export function objectAlias(this: WithObject): void { this.getNode(); }
export function generic<T>(this: Exec | T): void { this.getNode(); }
export function classSide(this: Exec | typeof Alone): void { this.getNode(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it('reads past a union written inside an intersection, to the member that names one type', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Alone, Exec, Load } from './types.js';
export interface OnlyC { c(): void }
export function first(x: (Exec | Alone) & OnlyC): void { x.c(); }
export function sameAbove(x: (Exec | Load) & OnlyC): void { x.c(); }
export function wrapped(x: Readonly<Exec | Alone> & OnlyC): void { x.c(); }
export function constrained<T extends (Exec | Alone) & OnlyC>(x: T): void { x.c(); }
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/use.ts:constrained -> src/use.ts:OnlyC.c',
      'POTENTIAL_CALL src/use.ts:first -> src/use.ts:OnlyC.c',
      'POTENTIAL_CALL src/use.ts:sameAbove -> src/use.ts:OnlyC.c',
      'POTENTIAL_CALL src/use.ts:wrapped -> src/use.ts:OnlyC.c',
    ], ['POTENTIAL_CALL']);
  });

  it.each([
    { name: 'a union', alias: 'Exec | Load', target: 'src/types.ts:Base.getNode' },
    { name: 'an intersection', alias: 'Exec & Load', target: 'src/types.ts:Base.getNode' },
  ])('keeps a value and $name alias of one name apart, whichever is called first', async ({ alias, target }) => {
    writeFiles(dir, {
      'src/types.ts': `${TYPES}export const Dual = class { getNode(): number { return 1; } };\nexport type Dual = ${alias};\n`,
      'src/a-type-first.ts': `import { Dual } from './types.js';
export function typeFirst(x: Dual): void { x.getNode(); }
export function valueAfter(): void { const c = new Dual(); c.getNode(); }
`,
      'src/b-value-first.ts': `import { Dual } from './types.js';
export function valueFirst(): void { const c = new Dual(); c.getNode(); }
export function typeAfter(x: Dual): void { x.getNode(); }
`,
    });

    await expectEdges(dir, [
      `POTENTIAL_CALL src/a-type-first.ts:typeFirst -> ${target}`,
      'POTENTIAL_CALL src/a-type-first.ts:valueAfter -> src/types.ts:Dual',
      `POTENTIAL_CALL src/b-value-first.ts:typeAfter -> ${target}`,
      'POTENTIAL_CALL src/b-value-first.ts:valueFirst -> src/types.ts:Dual',
    ], ['POTENTIAL_CALL']);
  });

  it.each([
    { name: 'a union becomes an intersection', before: 'Exec | Load', after: 'Exec & Load' },
    { name: 'an intersection becomes a union', before: 'Exec & Load', after: 'Exec | Load' },
    { name: 'a union gains a member with no row', before: 'Exec | Load', after: 'Exec | Load | Outside' },
    { name: 'an intersection is written the other way round', before: 'Exec & Load', after: 'Load & Exec' },
    { name: 'an intersection gains a first member with no row', before: 'Exec & Load', after: 'Outside & Exec & Load' },
  ])('follows the alias in an incremental run when $name', async ({ before, after }) => {
    const ctx = (parts: string): string => `import type { Exec, Load } from './types.js';\nimport type { Outside } from 'not-indexed';\nexport type Ctx = ${parts};\nexport type Unused = Outside;\n`;
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/ctx.ts': ctx(before),
      'src/z-alias.ts': `import type { Ctx } from './ctx.js';
export function viaAlias(this: Ctx): void { this.getNode(); }
export function ownAlias(this: Ctx): void { this.own(); }
`,
    });
    await indexIncremental(dir);

    editFile(dir, 'src/ctx.ts', ctx(after));
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });

  it.each([
    { name: 'declares the method itself', types: TYPES.replace('load(): void;', 'load(): void; getNode(): string;'), after: [
      'POTENTIAL_CALL (one of 2) src/z-use.ts:alias -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL (one of 2) src/z-use.ts:alias -> src/types.ts:Load.getNode',
      'POTENTIAL_CALL (one of 2) src/z-use.ts:inline -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL (one of 2) src/z-use.ts:inline -> src/types.ts:Load.getNode',
    ] },
    { name: 'is no longer in the union', types: TYPES.replace('export type Ctx = Exec | Load;', 'export type Ctx = Exec;'), after: [
      'POTENTIAL_CALL src/z-use.ts:alias -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL src/z-use.ts:inline -> src/types.ts:Base.getNode',
    ] },
  ])('follows the union in an incremental run when a member $name', async ({ types, after }) => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/n-ctx.ts': `import type { Ctx } from './types.js';\nexport type Mine = Ctx;\n`,
      'src/z-use.ts': `import type { Mine } from './n-ctx.js';
import type { Exec, Load } from './types.js';
export function alias(this: Mine): void { this.getNode(); }
export function inline(this: Exec | Load): void { this.getNode(); }
`,
    });
    await expectEdges(dir, [
      'POTENTIAL_CALL src/z-use.ts:alias -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL src/z-use.ts:inline -> src/types.ts:Base.getNode',
    ], ['POTENTIAL_CALL']);

    editFile(dir, 'src/types.ts', types);
    await indexIncremental(dir);

    await expectStoredEdges(dir, after, ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });
});
