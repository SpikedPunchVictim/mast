import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configFor, dumpGraph, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// `new X()` where the name `X` is an interface and no class (D206): the value
// `X` is something with no row, a constant set to another class or a declared
// variable, and the interface does not say what it constructs.
// ---------------------------------------------------------------------------

const TYPES = `export class Other { run(): void {} }
export interface Dual { run(): void }
export const Dual = Other;
export class Twin { run(): void {} }
export interface Twin { more(): void }
`;
const LIB = `import { Dual, Twin } from './types.js';
export const dual = new Dual();
export const twin = new Twin();
export const annotated: Dual = new Dual();
export class Holder {
  held = new Dual();
  heldTwin = new Twin();
  typed: Dual = new Dual();
  ofAField(): void { this.held.run(); }
  ofAFieldOfAClass(): void { this.heldTwin.run(); }
  ofAnAnnotatedField(): void { this.typed.run(); }
}
export function ofALocal(): void { const d = new Dual(); d.run(); }
export function ofALocalOfAClass(): void { const t = new Twin(); t.run(); }
// A local is read by the construction it is set to, with or without an annotation.
export function ofAnAnnotatedLocal(): void { const d: Dual = new Dual(); d.run(); }
export function ofTheExpression(): void { new Dual().run(); }
export function ofTheExpressionOfAClass(): void { new Twin().run(); }
`;
const USE = `import { annotated, dual, Holder, twin } from './lib.js';
export function ofAConstant(): void { dual.run(); }
export function ofAConstantOfAClass(): void { twin.run(); }
export function ofAnAnnotatedConstant(): void { annotated.run(); }
export function throughAField(h: Holder): void { h.held.run(); }
export function throughAFieldOfAClass(h: Holder): void { h.heldTwin.run(); }
`;

const call = (from: string, to: string): string => `POTENTIAL_CALL ${from} -> ${to}`;

describe('a method called on `new X()` where `X` is an interface and no class', () => {
  let dir: string;
  beforeEach(() => {
    dir = makeProject('constructed-interface-name');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores an edge where the name is a class or the value is annotated, and none where the interface is all there is', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/lib.ts': LIB, 'src/use.ts': USE });
    await indexFull(dir);

    const graph = await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
    const TWIN = 'src/types.ts:Twin.run';
    const DUAL = 'src/types.ts:Dual.run';
    expect(graph.edges.filter((line) => line.endsWith('.run'))).toEqual(
      [
        call('src/lib.ts:Holder.ofAFieldOfAClass', TWIN),
        // An annotation names the type, whatever the value of the name is.
        call('src/lib.ts:Holder.ofAnAnnotatedField', DUAL),
        call('src/lib.ts:ofALocalOfAClass', TWIN),
        call('src/lib.ts:ofTheExpressionOfAClass', TWIN),
        call('src/use.ts:ofAConstantOfAClass', TWIN),
        call('src/use.ts:ofAnAnnotatedConstant', DUAL),
        call('src/use.ts:throughAFieldOfAClass', TWIN),
      ].sort(),
    );
  });

  it('places the calls again when the name comes to be a class, and when it is an interface again', async () => {
    const files = { 'src/types.ts': TYPES, 'src/lib.ts': LIB, 'src/use.ts': USE };
    writeFiles(dir, files);
    await indexFull(dir);
    const toDual = async (): Promise<number> => (await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] })).edges.filter((line) => line.endsWith(':Dual.run')).length;
    expect(await toDual()).toBe(2);

    const asAClass = TYPES.replace('export interface Dual { run(): void }\nexport const Dual = Other;', 'export class Dual { run(): void {} }');
    expect(asAClass).not.toBe(TYPES);
    editFile(dir, 'src/types.ts', asAClass);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await toDual()).toBe(8);

    editFile(dir, 'src/types.ts', TYPES);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await toDual()).toBe(2);
  }, 30_000);
});
