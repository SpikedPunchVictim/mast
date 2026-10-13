import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configFor, dumpGraph, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on what a call returns when the call is given a class and
// is declared to return `InstanceType` of it (`inst.createInstance(X).m()`,
// vscode's IInstantiationService): checker-widening, stage 9.
// ---------------------------------------------------------------------------

const CTOR = 'Ctor extends new (...args: any[]) => unknown, R extends InstanceType<Ctor>';
const TYPES = `import type { AnyCtor, ImportedNewable } from './params.js';
export class Tool { run(): number { return 1; } }
export class Sub extends Tool { extra(): number { return 2; } }
export class Other { run(): string { return ''; } }
export class Box<V> { value!: V; open(): void {} }
export class Over extends Tool { override run(): number { return 3; } }
export class Tricky { static ctor = Other; run(): boolean { return true; } }
export interface Desc0<T> { readonly ctor: new () => T; }
type Lead<A> = A extends [...infer H, unknown] ? H : A;
export interface Inst { createInstance<${CTOR}>(ctor: Ctor, ...args: Lead<ConstructorParameters<Ctor>>): R; }
// As vscode declares it: whether a class can be given as a Desc0 is not read (D209).
export interface Either {
  createInstance<T>(descriptor: Desc0<T>): T;
  createInstance<${CTOR}>(ctor: Ctor, ...args: Lead<ConstructorParameters<Ctor>>): R;
}
export class Impl {
  createInstance(): Other;
  createInstance<${CTOR}>(ctor: Ctor, ...args: Lead<ConstructorParameters<Ctor>>): R;
  createInstance(given?: unknown): unknown { return given; }
}
export interface One { make<${CTOR}>(ctor: Ctor): R; }
export interface Abstract { make<C extends abstract new (...args: any[]) => unknown, R extends InstanceType<C>>(ctor: C): R; }
export interface Second { make<${CTOR}>(name: string, ctor: Ctor): R; }
export interface After {
  make<${CTOR}>(ctor: Ctor): R;
  make<T>(descriptor: Desc0<T>): T;
}
export function make<${CTOR}>(ctor: Ctor): R { return new ctor() as R; }
export interface AnyFirst {
  make(x: any): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface UnknownFirst {
  make(x: unknown): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface ParameterFirst {
  make<T>(x: T): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface UnionFirst {
  make(x: Desc0<Other> | Function): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface FunctionFirst {
  make(x: Function): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface ConstructorFirst {
  make(x: new () => Tool): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface ShortFirst {
  make(): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface Two {
  make<${CTOR}>(ctor: Ctor): R;
  make<${CTOR}>(ctor: Ctor, more: string): R;
}
export interface Twice { make<${CTOR}>(ctor: Ctor, other: Ctor): R; }
export interface Hint { make<${CTOR}>(ctor: Ctor, hint: R): R; }
export interface NoConstructor { make<Ctor extends object, R extends InstanceType<Ctor>>(ctor: Ctor): R; }
export interface NotInstance { make<Ctor extends new (...args: any[]) => unknown, R extends Other>(ctor: Ctor): R; }
export interface OfAnother { make<Ctor extends new (...args: any[]) => unknown, D extends new () => Other, R extends InstanceType<D>>(ctor: Ctor): R; }
export interface Listed { make<${CTOR}>(ctor: Ctor): R[]; }
export interface Wrapped { make<${CTOR}>(ctor: Ctor[]): R; }
export interface RestFirst {
  make(...xs: Desc0<Other>[]): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface AliasFirst {
  make(x: Newable): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
type Newable = new () => Tool;
export interface OfALibraryType { make<Ctor extends new (...args: any[]) => unknown, R extends Partial<Ctor>>(ctor: Ctor): R; }
export interface Also { make<${CTOR}>(ctor: Ctor, others: Ctor[]): R; }
export interface RestBefore {
  make(...xs: unknown[]): Other;
  make<${CTOR}>(name: string, ctor: Ctor): R;
}
export interface ThisBefore {
  make(this: Inst, x: any): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export function makeEither(): Other;
export function makeEither<${CTOR}>(ctor: Ctor): R;
export function makeEither(given?: unknown): unknown { return given; }
export interface ShortAfter {
  make<${CTOR}>(ctor: Ctor): R;
  make(): Other;
}
export interface RestAfter {
  make<${CTOR}>(ctor: Ctor): R;
  make(...xs: unknown[]): Other;
}
export interface LongerAfter {
  make<${CTOR}>(ctor: Ctor): R;
  make(x: unknown, hint: string): Other;
}
export function makeLonger<${CTOR}>(ctor: Ctor): R;
export function makeLonger(x: unknown, hint: string): Other;
export function makeLonger(x: unknown): unknown { return x; }
export interface NarrowThenAny {
  make<Ctor extends new () => Other, R extends InstanceType<Ctor>>(ctor: Ctor): R;
  make(x: unknown): Over;
}
export interface TwoPlaces {
  make<${CTOR}>(ctor: Ctor): R;
  make<${CTOR}>(a: unknown, ctor: Ctor): R;
}
export interface ImportedAliasFirst {
  make(x: AnyCtor): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface ImportedNewableFirst {
  make(x: ImportedNewable<unknown>): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface Type<T> extends Function { new (...args: any[]): T; }
export interface NewableFirst {
  make(x: Type<unknown>): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface Token {}
export interface EmptyFirst {
  make(x: Token): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface Named { readonly name: string; }
export interface NamedFirst {
  make(x: Named): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface RecordFirst {
  make(x: Record<string, any>): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface Defaulted { make<Ctor extends new (...args: any[]) => unknown, R extends InstanceType<Ctor> = any>(ctor: Ctor): R; }
export interface ThisFirst { make<${CTOR}>(this: Inst, ctor: Ctor): R; }
`;
const PARAMS = `export type AnyCtor = new (...args: any[]) => unknown;
export interface ImportedNewable<T> { new (...args: any[]): T; }
type ConstructorParameters<C> = C;
export interface OwnParameters { make<Ctor extends new (...args: any[]) => unknown, R extends InstanceType<Ctor>>(ctor: Ctor, other: ConstructorParameters<Ctor>): R; }
`;
const OWN = `import type { Other } from './types.js';
type InstanceType<C> = C extends unknown ? Other : never;
export interface Own { make<Ctor extends new (...args: any[]) => unknown, R extends InstanceType<Ctor>>(ctor: Ctor): R; }
`;
const USE = `import type { Own } from './own.js';
import type { OwnParameters } from './params.js';
import type { Defaulted, Either, RestAfter, ShortAfter, EmptyFirst, ImportedAliasFirst, ImportedNewableFirst, LongerAfter, NamedFirst, NarrowThenAny, NewableFirst, RecordFirst, TwoPlaces } from './types.js';
import type { Also, OfALibraryType, RestBefore, ThisBefore, Abstract, After, AliasFirst, AnyFirst, RestFirst, ThisFirst, ConstructorFirst, FunctionFirst, Hint, Impl, Inst, Listed, NoConstructor, NotInstance, OfAnother, One, ParameterFirst, Second, ShortFirst, Twice, Two, UnionFirst, UnknownFirst, Wrapped } from './types.js';
import { Box, make, makeEither, makeLonger, Other, Over, Sub, Tool, Tricky } from './types.js';
export function direct(inst: Inst): void { inst.createInstance(Tool).run(); }
export function aLocal(inst: Inst): void { const t = inst.createInstance(Tool); t.run(); }
export function inherited(inst: Inst): void { inst.createInstance(Sub).run(); }
export function generic(inst: Inst): void { inst.createInstance(Box).open(); }
export function withMore(inst: Inst): void { inst.createInstance(Tool, 1, 'a').run(); }
export function onAClass(impl: Impl): void { impl.createInstance(Tool).run(); }
export function oneWay(one: One): void { one.make(Tool).run(); }
export function abstractConstructor(a: Abstract): void { a.make(Tool).run(); }
export function secondParameter(s: Second): void { s.make('a', Tool).run(); }
export function shortAfter(a: ShortAfter): void { a.make(Tool).run(); }
export function aFunction(): void { make(Tool).run(); }
export function aThisParameter(t: ThisFirst): void { t.make(Tool).run(); }
export function aFunctionDeclaredTwice(): void { makeEither(Tool).run(); }
export function shortFirst(s: ShortFirst): void { s.make(Tool).run(); }
// Either signature returns an instance of the class given.
export function twoOfTheForm(a: Two): void { a.make(Tool).run(); }
export function aStaticOfTheName(inst: Inst): void { inst.createInstance(Tricky).run(); }

export function typeArguments(inst: Inst): void { inst.createInstance<typeof Tool, Sub>(Tool).extra(); }
export function descriptorFirst(e: Either): void { e.createInstance(Tool).run(); }
// The class fits the first signature, by its static side.
export function staticSideFits(e: Either): void { e.createInstance(Tricky).run(); }
export function signatureAfter(a: After): void { a.make(Tool).run(); }
export function restAfter(a: RestAfter): void { a.make(Tool).run(); }
export function anyFirst(a: AnyFirst): void { a.make(Tool).run(); }
export function unknownFirst(a: UnknownFirst): void { a.make(Tool).run(); }
export function parameterFirst(a: ParameterFirst): void { a.make(Tool).run(); }
export function unionFirst(a: UnionFirst): void { a.make(Tool).run(); }
export function functionFirst(a: FunctionFirst): void { a.make(Tool).run(); }
export function constructorFirst(a: ConstructorFirst): void { a.make(Tool).run(); }
export function restFirst(a: RestFirst): void { a.make(Tool).run(); }
export function aliasFirst(a: AliasFirst): void { a.make(Tool).run(); }
export function twice(t: Twice): void { t.make(Tool, Other).run(); }
export function hinted(h: Hint, over: Over): void { h.make(Tool, over).run(); }
export function ofALibraryType(o: OfALibraryType): void { o.make(Tool).run(); }
export function ofTheFilesOwn(o: Own): void { o.make(Tool).run(); }
export function also(a: Also): void { a.make(Tool, [Over]).run(); }
export function restBefore(r: RestBefore): void { r.make('a', Tool).run(); }
export function longerAfter(a: LongerAfter): void { a.make(Tool, 'h').run(); }
export function aFunctionLongerAfter(): void { makeLonger(Tool, 'h').run(); }
export function narrowThenAny(a: NarrowThenAny): void { a.make(Tool).run(); }
export function twoPlaces(t: TwoPlaces): void { t.make(Over, Tool).run(); }
export function importedAliasFirst(a: ImportedAliasFirst): void { a.make(Tool).run(); }
export function importedNewableFirst(a: ImportedNewableFirst): void { a.make(Tool).run(); }
export function newableFirst(a: NewableFirst): void { a.make(Tool).run(); }
export function emptyFirst(a: EmptyFirst): void { a.make(Tool).run(); }
export function namedFirst(a: NamedFirst): void { a.make(Tool).run(); }
export function recordFirst(a: RecordFirst): void { a.make(Tool).run(); }
export function defaulted(d: Defaulted): void { d.make(Tool).run(); }
export function ownParameters(o: OwnParameters): void { o.make(Over, Tool).run(); }
export function thisBefore(t: ThisBefore): void { t.make(Tool).run(); }
export function noConstructor(n: NoConstructor): void { n.make(Tool).run(); }
export function notInstance(n: NotInstance): void { n.make(Tool).run(); }
export function ofAnother(n: OfAnother): void { n.make(Tool).run(); }
export function listed(l: Listed): void { l.make(Tool).run(); }
export function wrapped(w: Wrapped): void { w.make([Tool]).run(); }
const Alias = Tool;
export function aConstant(inst: Inst): void { inst.createInstance(Alias).run(); }
export function aDescriptor(e: Either, d: { ctor: new () => Other }): void { e.createInstance(d).run(); }
`;
const call = (from: string, to: string): string => `POTENTIAL_CALL src/use.ts:${from} -> src/types.ts:${to}`;

describe('a method called on what a call returns when it returns `InstanceType` of the class it is given', () => {
  let dir: string;
  beforeEach(() => {
    dir = makeProject('instance-type-argument');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const memberCalls = async (): Promise<readonly string[]> =>
    (await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] })).edges.filter((line) => line.startsWith('POTENTIAL_CALL src/use.ts:') && /\.(run|open|extra)$/.test(line));

  it('follows the call to the method of the class given, and stores no edge for any other form', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/own.ts': OWN, 'src/params.ts': PARAMS, 'src/use.ts': USE });
    await indexFull(dir);

    expect(await memberCalls()).toEqual(
      [
        call('direct', 'Tool.run'),
        call('aLocal', 'Tool.run'),
        call('inherited', 'Tool.run'),
        call('generic', 'Box.open'),
        call('withMore', 'Tool.run'),
        call('onAClass', 'Tool.run'),
        call('oneWay', 'Tool.run'),
        call('abstractConstructor', 'Tool.run'),
        call('secondParameter', 'Tool.run'),
        call('shortAfter', 'Tool.run'),
        call('aFunction', 'Tool.run'),
        call('aThisParameter', 'Tool.run'),
        call('aFunctionDeclaredTwice', 'Tool.run'),
        call('shortFirst', 'Tool.run'),
        call('twoOfTheForm', 'Tool.run'),
        call('aStaticOfTheName', 'Tricky.run'),
      ].sort(),
    );
  });

  it('places the call again when the declaration comes to have the form, and when it loses it', async () => {
    const before = TYPES.replace(`export interface One { make<${CTOR}>(ctor: Ctor): R; }`, 'export interface One { make(ctor: unknown): Other; }');
    expect(before).not.toBe(TYPES);
    writeFiles(dir, { 'src/types.ts': before, 'src/own.ts': OWN, 'src/params.ts': PARAMS, 'src/use.ts': USE });
    await indexFull(dir);
    const oneWay = async (): Promise<readonly string[]> => (await memberCalls()).filter((line) => line.includes(':oneWay '));
    expect(await oneWay()).toEqual([call('oneWay', 'Other.run')]);

    editFile(dir, 'src/types.ts', TYPES);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await oneWay()).toEqual([call('oneWay', 'Tool.run')]);

    editFile(dir, 'src/types.ts', before);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await oneWay()).toEqual([call('oneWay', 'Other.run')]);
  }, 30_000);
});
