import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on a class field that has no annotation and is set from a
// call of a function (`private readonly a = make(); … this.a.run()`), read by
// the return type the function declares, as the same call held in a local
// constant is (s52 group G05, s57).
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other extends Tool { override run(): void {} }
export interface Reader { read(): number }
export interface Writer { write(n: number): void }
export interface Both extends Reader, Writer {}
`;
const MAKERS = `import * as t from './types.js';
import { Both, Other, Tool } from './types.js';
export function make(): Tool { return new Tool(); }
export const arrow = (): Tool => new Tool();
export function both(): Both { throw new Error('x'); }
export function over(a: string): Other;
export function over(a: number): Other;
export function over(a: unknown): Tool { return new Other(); }
export function split(a: string): Tool;
export function split(a: number): Other;
export function split(a: unknown): Tool { return new Tool(); }
export function inferred() { return new Tool(); }
export function either(): Tool | Other { return new Tool(); }
export function generic<T>(x: T): T { return x; }
export function anything(): any { return new Tool(); }
export function viaNamespace(): t.Tool { return new Tool(); }
export class Thenable { then(): void {} run(): void {} }
export function thenable(): Thenable { return new Thenable(); }
export async function later(): Promise<Tool> { return new Tool(); }
`;
const MAKER_CALLS = [
  'POTENTIAL_CALL src/makers.ts:anything -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:arrow -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:either -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:inferred -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:later -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:make -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:over -> src/types.ts:Other',
  'POTENTIAL_CALL src/makers.ts:split -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:thenable -> src/makers.ts:Thenable',
  'POTENTIAL_CALL src/makers.ts:viaNamespace -> src/types.ts:Tool',
];
const RUN = 'src/types.ts:Tool.run';

describe('a method called on a field that is set from a call of a function', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('field-from-call-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the field as what the function declares it returns, through the interface and its parents', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': MAKERS,
      'src/box.ts': `import { arrow, both, make, over, viaNamespace } from './makers.js';
export class Box {
  private readonly a = make();
  private b = arrow();
  static c = make();
  private d = both();
  private e = over('x');
  private f = viaNamespace();
  viaA(): void { this.a.run(); }
  viaB(): void { this.b.run(); }
  static viaC(): void { this.c.run(); }
  viaD(): void { this.d.read(); this.d.write(1); }
  viaE(): void { this.e.run(); }
  viaF(): void { this.f.run(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:arrow',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:both',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:make',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:over',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:viaNamespace',
        'POTENTIAL_CALL src/box.ts:Box.viaA -> ' + RUN,
        'POTENTIAL_CALL src/box.ts:Box.viaB -> ' + RUN,
        'POTENTIAL_CALL src/box.ts:Box.viaC -> ' + RUN,
        'POTENTIAL_CALL src/box.ts:Box.viaD -> src/types.ts:Reader.read',
        'POTENTIAL_CALL src/box.ts:Box.viaD -> src/types.ts:Writer.write',
        'POTENTIAL_CALL src/box.ts:Box.viaE -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/box.ts:Box.viaF -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the function does not say one type, as for a local constant', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': MAKERS,
      'src/box.ts': `import { anything, either, generic, inferred, later, split } from './makers.js';
export class Box {
  private a = inferred();
  private b = either();
  private c = generic(1);
  private d = split('x');
  private e = anything();
  private g = later();
  viaA(): void { this.a.run(); }
  viaB(): void { this.b.run(); }
  viaC(): void { this.c.run(); }
  viaD(): void { this.d.run(); }
  viaE(): void { this.e.run(); }
  viaG(): void { this.g.run(); }
  async awaitedG(): Promise<void> { (await this.g).run(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:anything',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:either',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:generic',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:inferred',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:later',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:split',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the name in the initializer is not the function at the call', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': MAKERS,
      'src/box.ts': `import { arrow, make, thenable } from './makers.js';
export class Box {
  private a = make();
  private t = thenable();
  shadowedByAnAlias(): void { const make = arrow; this.a.run(); make(); }
  awaitedThenable(): Promise<void> { return (async () => { (await this.t).run(); })(); }
  shadowedByAParameter(make: () => { run(): void }): void { this.a.run(); make(); }
  shadowedByALocal(): void { const make = (): { run(): void } => ({ run() {} }); this.a.run(); make(); }
  ownThis(): void { function inner(this: { a: { run(): void } }): void { this.a.run(); } void inner; }
  ownThisCalled(): void { const f = function (this: Box): void { this.a.run(); }; void f; }
  anArrow(): void { const f = (): void => { this.a.run(); }; void f; }
}
`,
    });

    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:make',
        'POTENTIAL_CALL src/box.ts:Box -> src/makers.ts:thenable',
        'POTENTIAL_CALL src/box.ts:Box.anArrow -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
  });
});
