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
import type * as descs from './descs.js';
import type { FunctionsOwn, Needed, OnlyOptional } from './descs.js';
export class Tool { run(): number { return 1; } }
export class Sub extends Tool { extra(): number { return 2; } }
export class Other { run(): string { return ''; } }
export class Box<V> { value!: V; open(): void {} }
export class Over extends Tool { override run(): number { return 3; } }
export class Tricky { static ctor = Other; run(): boolean { return true; } }
export interface Desc0<T> { readonly ctor: new () => T; }
type Lead<A> = A extends [...infer H, unknown] ? H : A;
export interface Inst { createInstance<${CTOR}>(ctor: Ctor, ...args: Lead<ConstructorParameters<Ctor>>): R; }
// As vscode declares it: a class has no ctor, so it is no Desc0.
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
export interface ByNamespace {
  make<T>(d: descs.Scoped<T>): T;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface ByImport {
  make<T>(d: Needed<T>): T;
  make<${CTOR}>(ctor: Ctor): R;
}
export class Holder { held = 1; }
export interface TwoFields { ctor: string; name: string; }
export interface OmittedFirst {
  make(d: Omit<TwoFields, 'ctor'>): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface PickedFirst {
  make(d: Pick<TwoFields, 'name'>): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface PartialFirst {
  make(d: Partial<Holder>): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface WithAnyFirst {
  make(d: Holder & any): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface OrUndefinedFirst {
  make(d: Holder | undefined): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export class OptionalProperty { name = ''; constructor(public ctor?: string) {} }
export interface OptionalPropertyFirst {
  make(d: OptionalProperty, o: { v?: boolean }): Other;
  make<${CTOR}>(ctor: Ctor, o: { v?: boolean }): R;
}
export interface OptionalQuoted { 'ctor'?(): void; toString(): string; }
export interface OptionalQuotedFirst {
  make(d: OptionalQuoted, o: { v?: boolean }): Other;
  make<${CTOR}>(ctor: Ctor, o: { v?: boolean }): R;
}
export interface NeededProperty { ctor: string; }
export interface NeededPropertyFirst {
  make(d: NeededProperty, o: { v?: boolean }): Other;
  make<${CTOR}>(ctor: Ctor, o: { v?: boolean }): R;
}
export interface LooseFirst { other?: string; }
export interface LooseFirst { ctor: string; }
export interface MergedFirst {
  make(d: LooseFirst): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export class StaticBase { static ctor = ''; }
export class Derived extends StaticBase { run(): number { return 4; } }
export type FieldOrFunction = { ctor: string } | Function;
export type FieldAlias = { ctor: string };
export interface AliasWithAFieldFirst {
  make(d: FieldOrFunction): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface AliasOfAnObjectFirst {
  make(d: FieldAlias): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export class StaticOnly { static held = 1; }
export interface StaticOnlyFirst {
  make(d: StaticOnly): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
const key = 'name';
export interface Computed { [key]: string; }
export interface ComputedFirst {
  make(d: Computed): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface Many extends Array<unknown> { tag: string; }
export interface RestOfANamedType {
  make(...ds: Many): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface ClassFirst {
  make(d: Holder): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface OptionalFirst {
  make(d: OnlyOptional): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface FunctionsOwnFirst {
  make(d: FunctionsOwn): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface TwoBefore {
  make<T>(d: Needed<T>): T;
  make(d: Holder): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface UnionBefore {
  make<T>(d: Needed<T> | Holder): T;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface PromisedBefore {
  make(d: Promise<Holder>): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface ParameterOfTheName {
  make<Needed>(d: Needed): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export interface IntersectionBefore {
  make(d: Holder & Token): Other;
  make<${CTOR}>(ctor: Ctor): R;
}
export function makeGuarded<T>(d: Needed<T>): T;
export function makeGuarded<${CTOR}>(ctor: Ctor): R;
export function makeGuarded(given: unknown): unknown { return given; }
export interface ThisFirst { make<${CTOR}>(this: Inst, ctor: Ctor): R; }
`;
const DESCS = `export interface Needed<T> { readonly ctor: new () => T; }
export interface Scoped<T> { readonly made: new () => T; }
export interface OnlyOptional { ctor?: string; }
export interface FunctionsOwn { readonly name: string; length: number; prototype: unknown; }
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
import type { MergedFirst, NeededPropertyFirst, OmittedFirst, OptionalPropertyFirst, OptionalQuotedFirst, OrUndefinedFirst, PartialFirst, PickedFirst, WithAnyFirst, AliasOfAnObjectFirst, AliasWithAFieldFirst, ComputedFirst, RestOfANamedType, StaticOnlyFirst, ByImport, ByNamespace, ClassFirst, FunctionsOwnFirst, IntersectionBefore, OptionalFirst, ParameterOfTheName, PromisedBefore, TwoBefore, UnionBefore, Defaulted, Either, RestAfter, ShortAfter, EmptyFirst, ImportedAliasFirst, ImportedNewableFirst, LongerAfter, NamedFirst, NarrowThenAny, NewableFirst, RecordFirst, TwoPlaces } from './types.js';
import type { Also, OfALibraryType, RestBefore, ThisBefore, Abstract, After, AliasFirst, AnyFirst, RestFirst, ThisFirst, ConstructorFirst, FunctionFirst, Hint, Impl, Inst, Listed, NoConstructor, NotInstance, OfAnother, One, ParameterFirst, Second, ShortFirst, Twice, Two, UnionFirst, UnknownFirst, Wrapped } from './types.js';
import { Derived, Box, make, makeEither, makeGuarded, makeLonger, Other, Over, Sub, Tool, Tricky } from './types.js';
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
export function descriptorFirst(e: Either): void { e.createInstance(Tool).run(); }
// Not what the compiler says: the class fits the first signature, by its static side.
export function staticSideFits(e: Either): void { e.createInstance(Tricky).run(); }
export function signatureAfter(a: After): void { a.make(Tool).run(); }
export function neededPropertyFirst(f: NeededPropertyFirst, o: any): void { f.make(Tool, o).run(); }
export function mergedFirst(f: MergedFirst): void { f.make(Tool).run(); }
// Not what the compiler says, as staticSideFits: the static is one the class inherits.
export function staticSideInherited(e: Either): void { e.createInstance(Derived).run(); }
export function byNamespace(b: ByNamespace): void { b.make(Tool).run(); }
export function byImport(b: ByImport): void { b.make(Tool).run(); }
export function classFirst(c: ClassFirst): void { c.make(Tool).run(); }
export function aFunctionGuarded(): void { makeGuarded(Tool).run(); }
export function shortFirst(s: ShortFirst): void { s.make(Tool).run(); }
// Either signature returns an instance of the class given.
export function twoOfTheForm(a: Two): void { a.make(Tool).run(); }
export function aStaticOfTheName(inst: Inst): void { inst.createInstance(Tricky).run(); }

export function typeArguments(inst: Inst): void { inst.createInstance<typeof Tool, Sub>(Tool).extra(); }
export function omittedFirst(f: OmittedFirst): void { f.make(Tool).run(); }
export function pickedFirst(f: PickedFirst): void { f.make(Tool).run(); }
export function partialFirst(f: PartialFirst): void { f.make(Tool).run(); }
export function withAnyFirst(f: WithAnyFirst): void { f.make(Tool).run(); }
export function orUndefinedFirst(f: OrUndefinedFirst): void { f.make(Tool).run(); }
export function optionalPropertyFirst(f: OptionalPropertyFirst, o: any): void { f.make(Tool, o).run(); }
export function optionalQuotedFirst(f: OptionalQuotedFirst, o: any): void { f.make(Tool, o).run(); }
export function aliasWithAFieldFirst(f: AliasWithAFieldFirst): void { f.make(Tool).run(); }
// An alias of an object type that needs the field refuses a class too, and is not read.
export function aliasOfAnObjectFirst(f: AliasOfAnObjectFirst): void { f.make(Tool).run(); }
export function staticOnlyFirst(f: StaticOnlyFirst): void { f.make(Tool).run(); }
export function computedFirst(f: ComputedFirst): void { f.make(Tool).run(); }
export function restOfANamedType(f: RestOfANamedType): void { f.make(Tool).run(); }
export function optionalFirst(o: OptionalFirst): void { o.make(Tool).run(); }
export function functionsOwnFirst(f: FunctionsOwnFirst): void { f.make(Tool).run(); }
export function twoBefore(t: TwoBefore): void { t.make(Tool).run(); }
export function unionBefore(u: UnionBefore): void { u.make(Tool).run(); }
export function promisedBefore(p: PromisedBefore): void { p.make(Tool).run(); }
export function parameterOfTheName(p: ParameterOfTheName): void { p.make(Tool).run(); }
export function intersectionBefore(i: IntersectionBefore): void { i.make(Tool).run(); }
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
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/own.ts': OWN, 'src/descs.ts': DESCS, 'src/params.ts': PARAMS, 'src/use.ts': USE });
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
        call('descriptorFirst', 'Tool.run'),
        call('staticSideFits', 'Tricky.run'),
        call('signatureAfter', 'Tool.run'),
        call('neededPropertyFirst', 'Tool.run'),
        call('mergedFirst', 'Tool.run'),
        call('staticSideInherited', 'Derived.run'),
        call('byNamespace', 'Tool.run'),
        call('byImport', 'Tool.run'),
        call('classFirst', 'Tool.run'),
        call('aFunctionGuarded', 'Tool.run'),
        call('shortFirst', 'Tool.run'),
        call('twoOfTheForm', 'Tool.run'),
        call('aStaticOfTheName', 'Tricky.run'),
      ].sort(),
    );
  });

  it('places the call again when the declaration comes to have the form, and when it loses it', async () => {
    const before = TYPES.replace(`export interface One { make<${CTOR}>(ctor: Ctor): R; }`, 'export interface One { make(ctor: unknown): Other; }');
    expect(before).not.toBe(TYPES);
    writeFiles(dir, { 'src/types.ts': before, 'src/own.ts': OWN, 'src/descs.ts': DESCS, 'src/params.ts': PARAMS, 'src/use.ts': USE });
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

  it.each([
    ['is no longer needed', 'export interface Needed<T> { readonly ctor?: new () => T; }'],
    ['goes', 'export interface Needed<T> { readonly name: string; }'],
    ['is all the type has, and the type becomes an alias', 'export type Needed<T> = new () => T;'],
    ['is declared in the second of two declarations and not the first', 'export interface Needed<T> { readonly other?: T; }\nexport interface Needed<T> { readonly name: string; }'],
  ])('places the call again when the field a class lacks %s in the file of the type before', async (_how, declared) => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/own.ts': OWN, 'src/descs.ts': DESCS, 'src/params.ts': PARAMS, 'src/use.ts': USE });
    await indexFull(dir);
    const guarded = async (): Promise<readonly string[]> => (await memberCalls()).filter((line) => /:(byImport|byNamespace|aFunctionGuarded) /.test(line));
    const all = [call('aFunctionGuarded', 'Tool.run'), call('byImport', 'Tool.run'), call('byNamespace', 'Tool.run')];
    expect(await guarded()).toEqual(all);

    const once = DESCS.replace('export interface Needed<T> { readonly ctor: new () => T; }', declared);
    const without = once.replace('export interface Scoped<T> { readonly made: new () => T; }', declared.replace('Needed', 'Scoped').replace('ctor', 'made'));
    expect(once).not.toBe(DESCS);
    expect(without).not.toBe(once);
    editFile(dir, 'src/descs.ts', without);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await guarded()).toEqual([]);

    editFile(dir, 'src/descs.ts', DESCS);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await guarded()).toEqual(all);
  }, 60_000);
});
