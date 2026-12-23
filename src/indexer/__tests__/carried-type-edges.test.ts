import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FILE_TOP_LEVEL } from '../../ast/types.js';
import { configFor, dumpGraph, editFile, expectGraphEqualsFullIndex, expectMemberTypes, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on what a generic call returns, where the call's type is
// the type argument of the constant it is given (`accessor.get(ITool).run()`
// with `get<T>(id: ServiceIdentifier<T>): T` and
// `const ITool = createDecorator<ITool>('tool')`): checker-widening, stage 5
// of the member types.
// ---------------------------------------------------------------------------

const SERVICES = `export interface ServiceIdentifier<T> { (...args: unknown[]): void; type: T }
export interface Other<T> { type: T }
export interface ApiRef<T, TId extends string = string> { readonly id: TId; readonly T: T }
export function createDecorator<T>(id: string): ServiceIdentifier<T> { return id as never; }
export function createApiRef<T>(config: { id: string }): ApiRef<T> { return config as never; }
export function createOther<T>(id: string): Other<T> { return id as never; }
export function ofTwo<T, A>(id: A): ServiceIdentifier<T> { return id as never; }
export function ofItAndAnArray<T>(id: string): Pair<T, T[]> { return id as never; }
export function ofAnArray<T>(id: string): ServiceIdentifier<T[]> { return id as never; }
export function twice<T>(id: string): Pair<T, T> { return id as never; }
export function second<T>(id: string): Pair<string, T> { return id as never; }
export function overloaded<T>(id: string): ServiceIdentifier<T>;
export function overloaded<T>(id: number): Other<T>;
export function overloaded(id: unknown): unknown { return id; }
export function sameName<T>(id: string): ServiceIdentifier<T>;
export function sameName<T>(id: number): ServiceIdentifier<T[]>;
export function sameName(id: unknown): unknown { return id; }
export const arrow = <T>(id: string): ServiceIdentifier<T> => id as never;
export interface Pair<A, B> { a: A; b: B }
export interface ServicesAccessor {
  get<T>(id: ServiceIdentifier<T>): T;
  theSecond<T>(name: string, id: ServiceIdentifier<T>): T;
  ofAPair<T>(id: Pair<string, T>): T;
  ofAPairFirst<T>(id: Pair<T, string>): T;
  ofItAndAnArray<T>(id: Pair<T, T[]>): T;
  defaulted<T>(id: ServiceIdentifier<T>, fallback?: ServiceIdentifier<T>): T;
  optional<T>(id?: ServiceIdentifier<T>): T;
  later<T>(id: ServiceIdentifier<T>): Promise<T>;
  many<T>(id: ServiceIdentifier<T>): T[];
  twice<T>(id: ServiceIdentifier<T>, fallback: T): T;
  both<T>(a: ServiceIdentifier<T>, b: ServiceIdentifier<T>): T;
  nested<T>(id: ServiceIdentifier<ServiceIdentifier<T>>): T;
  ofTheSame<T>(id: Pair<T, T>): T;
  orNothing<T>(id: ServiceIdentifier<T> | undefined): T;
  another<T, U>(id: ServiceIdentifier<U>): T;
  typed<T>(this: Holder<T>, id: ServiceIdentifier<T>): T;
  over<T>(id: ServiceIdentifier<T>): T;
  over(id: string): Tool;
}
export interface Holder<T> { held: T }
export declare class Tool { run(): void }
export function useApi<T>(ref: ApiRef<T>): T { return ref as never; }
export const useArrow = <T>(ref: ApiRef<T>): T => ref as never;
export class Box<T> { open(id: ServiceIdentifier<T>): T { return id as never; } }
`;
const STORED = [
  'src/services.ts:ServicesAccessor.get() is what argument 0 carries, as src/services.ts:ServiceIdentifier at 0',
  'src/services.ts:ServicesAccessor.ofAPair() is what argument 0 carries, as src/services.ts:Pair at 1',
  'src/services.ts:ServicesAccessor.ofAPairFirst() is what argument 0 carries, as src/services.ts:Pair at 0',
  'src/services.ts:ServicesAccessor.optional() is what argument 0 carries, as src/services.ts:ServiceIdentifier at 0',
  'src/services.ts:ServicesAccessor.theSecond() is what argument 1 carries, as src/services.ts:ServiceIdentifier at 0',
  'src/services.ts:arrow() is src/services.ts:ServiceIdentifier, carrying its type argument at 0',
  'src/services.ts:createApiRef() is src/services.ts:ApiRef, carrying its type argument at 0',
  'src/services.ts:createDecorator() is src/services.ts:ServiceIdentifier, carrying its type argument at 0',
  'src/services.ts:createOther() is src/services.ts:Other, carrying its type argument at 0',
  'src/services.ts:ofAnArray() is src/services.ts:ServiceIdentifier',
  'src/services.ts:ofItAndAnArray() is src/services.ts:Pair',
  'src/services.ts:ofTwo() is src/services.ts:ServiceIdentifier',
  'src/services.ts:sameName() is src/services.ts:ServiceIdentifier',
  'src/services.ts:second() is src/services.ts:Pair, carrying its type argument at 1',
  'src/services.ts:twice() is src/services.ts:Pair',
  'src/services.ts:useApi() is what argument 0 carries, as src/services.ts:ApiRef at 0',
  'src/services.ts:useArrow() is what argument 0 carries, as src/services.ts:ApiRef at 0',
];
const TYPES = `import { arrow, createApiRef, createDecorator, createDecorator as renamedMaker, createOther, ofAnArray, ofTwo, overloaded, sameName, second, twice, useApi } from './services.js';
import * as services from './services.js';
import type { ServiceIdentifier } from './services.js';
export interface ITool { run(): void }
export const ITool = createDecorator<ITool>('tool');
export interface Api { run(): void }
export class Impl implements Api { run(): void {} }
export interface Extended extends Api {}
export interface Holder { api: Api }
export const apiRef = createApiRef<Api>({ id: 'api' });
export const implRef = createDecorator<Impl>('impl');
export const extendedRef = createDecorator<Extended>('extended');
export const holderRef = createDecorator<Holder>('holder');
export const arrowRef = arrow<Api>('arrow');
export const pairRef = second<Api>('pair');
const notExported = createDecorator<Api>('hidden');
export const otherRef = createOther<Api>('other');
export const noTypeArgument = createDecorator('none');
export const annotated: ServiceIdentifier<Impl> = createDecorator<Api>('annotated');
export const twoWritten = ofTwo<Api, string>('two');
export const anArray = ofAnArray<Api>('array');
export const writtenTwice = twice<Api>('twice');
export const twoSignatures = overloaded<Api>('over');
export const twoSignaturesOfOneName = sameName<Api>('same');
export const notARef = useApi<Api>(apiRef);
export const ofANamespace = services.createDecorator<Api>('namespace');
export const byARenamedMaker = renamedMaker<Api>('renamed');
const hiddenRef = createDecorator<Api>('hidden');
const shownRef = createDecorator<Impl>('shown');
export { shownRef as hiddenRef };
export const aUnion = createDecorator<Api | Impl>('union');
export let reassigned = createDecorator<Api>('let');
export const awaited = await Promise.resolve(createDecorator<Api>('awaited'));
export function made(): void { void notExported; }
`;
const RUN = 'src/types.ts:Api.run';
const GET = 'src/services.ts:ServicesAccessor.get';
const call = (from: string, to: string): string => `POTENTIAL_CALL src/use.ts:${from} -> ${to}`;

/** The calls stored from `src/use.ts`, as the graph stands. */
async function callsFromUse(dir: string): Promise<readonly string[]> {
  const dump = await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
  return dump.edges.filter((line) => line.startsWith('POTENTIAL_CALL src/use.ts:'));
}

/** Runs a full index and requires the calls from `src/use.ts` to be `expected`, no more and no fewer. */
async function expectCallsFromUse(dir: string, expected: readonly string[]): Promise<void> {
  await indexFull(dir);
  expect(await callsFromUse(dir)).toEqual([...expected].sort());
}

describe('a call on what a generic call returns, by the type argument of the constant it is given', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('carried-type-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores which type argument a function returns its own in, and which argument a call takes its return from', async () => {
    writeFiles(dir, { 'src/services.ts': SERVICES });

    await expectMemberTypes(dir, STORED);
  });

  it('follows the call to the type the constant was made for', async () => {
    writeFiles(dir, {
      'src/services.ts': SERVICES,
      'src/types.ts': TYPES,
      'src/barrel.ts': `export * from './types.js';\n`,
      'src/use.ts': `import type { ServicesAccessor } from './services.js';
import { useApi, useArrow } from './services.js';
import { ITool, apiRef, extendedRef as renamed, arrowRef, byARenamedMaker, extendedRef, holderRef, implRef, pairRef } from './types.js';
import { ITool as besideAnInterface, implRef as throughABarrel } from './barrel.js';
export function chained(a: ServicesAccessor): void { a.get(ITool).run(); }
export function aConstant(a: ServicesAccessor): void { const tool = a.get(ITool); tool.run(); }
export function namedAsNothing(a: ServicesAccessor): void { a.get(implRef).run(); }
export function inherited(a: ServicesAccessor): void { a.get(extendedRef).run(); }
export function thenAField(a: ServicesAccessor): void { a.get(holderRef).api.run(); }
export function underAnotherName(a: ServicesAccessor): void { a.theSecond('a', renamed).run(); }
export function throughABarrel_(a: ServicesAccessor): void { a.get(throughABarrel).run(); }
export function optional(a: ServicesAccessor): void { a.optional(implRef).run(); }
export function besideAnInterfaceBehindAStar(a: ServicesAccessor): void { a.get(besideAnInterface).run(); }
export function makerUnderAnotherName(a: ServicesAccessor): void { a.get(byARenamedMaker).run(); }
export function madeByAnArrow(a: ServicesAccessor): void { a.get(arrowRef).run(); }
export function atTheSecond(a: ServicesAccessor): void { a.ofAPair(pairRef).run(); }
export function aFunction(): void { useApi(apiRef).run(); }
export function aFunctionAndAConstant(): void { const api = useApi(apiRef); api.run(); }
export function anArrow(): void { useArrow(apiRef).run(); }
export class Holds {
  constructor(private readonly accessor: ServicesAccessor) {}
  ofAField(): void { this.accessor.get(ITool).run(); }
}
`,
    });

    await expectCallsFromUse(dir, [
      call('Holds.ofAField', GET),
      call('Holds.ofAField', 'src/types.ts:ITool.run'),
      call('aConstant', GET),
      call('aConstant', 'src/types.ts:ITool.run'),
      call('aFunction', 'src/services.ts:useApi'),
      call('aFunction', RUN),
      call('aFunctionAndAConstant', 'src/services.ts:useApi'),
      call('aFunctionAndAConstant', RUN),
      call('anArrow', 'src/services.ts:useArrow'),
      call('anArrow', RUN),
      call('atTheSecond', 'src/services.ts:ServicesAccessor.ofAPair'),
      call('atTheSecond', RUN),
      call('besideAnInterfaceBehindAStar', GET),
      call('besideAnInterfaceBehindAStar', 'src/types.ts:ITool.run'),
      call('chained', GET),
      call('chained', 'src/types.ts:ITool.run'),
      call('inherited', GET),
      call('inherited', RUN),
      call('madeByAnArrow', GET),
      call('madeByAnArrow', RUN),
      call('makerUnderAnotherName', GET),
      call('makerUnderAnotherName', RUN),
      call('namedAsNothing', GET),
      call('namedAsNothing', 'src/types.ts:Impl.run'),
      call('optional', 'src/services.ts:ServicesAccessor.optional'),
      call('optional', 'src/types.ts:Impl.run'),
      call('thenAField', GET),
      call('thenAField', RUN),
      call('throughABarrel_', GET),
      call('throughABarrel_', 'src/types.ts:Impl.run'),
      call('underAnotherName', 'src/services.ts:ServicesAccessor.theSecond'),
      call('underAnotherName', RUN),
    ]);
  });

  it('stores no edge where the constant does not say one type, or was made for another generic type than the call takes', async () => {
    writeFiles(dir, {
      'src/services.ts': SERVICES,
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Box, Holder, ServicesAccessor } from './services.js';
import { useApi } from './services.js';
import * as types from './types.js';
import { Impl, aUnion, anArray, annotated, apiRef, awaited, hiddenRef, implRef, noTypeArgument, notARef, ofANamespace, otherRef, pairRef, reassigned, twoSignatures, twoSignaturesOfOneName, twoWritten, writtenTwice } from './types.js';
export function ofAnotherType(a: ServicesAccessor): void { a.get(otherRef).run(); }
export function anAliasForAnInterface(a: ServicesAccessor): void { a.get(apiRef).run(); }
export function anInterfaceForAnAlias(): void { useApi(implRef).run(); }
export function atAnotherPlace(a: ServicesAccessor): void { a.ofAPairFirst(pairRef).run(); }
export function madeByACallThatTakesOne(): void { useApi(notARef).run(); }
export function madeThroughANamespace(a: ServicesAccessor): void { a.get(ofANamespace).run(); }
export function anotherUnderItsName(a: ServicesAccessor): void { a.get(hiddenRef).run(); }
export function twoSignaturesOfOneName_(a: ServicesAccessor): void { a.get(twoSignaturesOfOneName).run(); }
export function alsoAFallback(a: ServicesAccessor): void { a.defaulted(implRef).run(); }
export function noTypeWritten(a: ServicesAccessor): void { a.get(noTypeArgument).run(); }
export function anAnnotation(a: ServicesAccessor): void { a.get(annotated).run(); }
export function twoTypeArguments(a: ServicesAccessor): void { a.get(twoWritten).run(); }
export function madeForAnArray(a: ServicesAccessor): void { a.get(anArray).run(); }
export function madeForBoth(a: ServicesAccessor): void { a.ofTheSame(writtenTwice).run(); }
export function madeTwoWays(a: ServicesAccessor): void { a.get(twoSignatures).run(); }
export function madeForAUnion(a: ServicesAccessor): void { a.get(aUnion).run(); }
export function notAConstant(a: ServicesAccessor): void { a.get(reassigned).run(); }
export function madeBehindAnAwait(a: ServicesAccessor): void { a.get(awaited).run(); }
export function aClass(a: ServicesAccessor): void { a.get(Impl as never).run(); }
export function typeArgumentWritten(a: ServicesAccessor): void { a.get<Impl>(apiRef as never).run(); }
export function aParameter(a: ServicesAccessor, implRef: never): void { a.get(implRef).run(); }
export function aLocal(a: ServicesAccessor): void { const implRef = apiRef as never; a.get(implRef).run(); }
export function aMember(a: ServicesAccessor): void { a.get(types.implRef).run(); }
export function theWrongPosition(a: ServicesAccessor): void { a.theSecond(implRef as never, 'a' as never).run(); }
export function aPromise(a: ServicesAccessor): void { a.later(implRef).run(); }
export function anArrayOfIt(a: ServicesAccessor): void { a.many(implRef).run(); }
export function writtenTwiceOver(a: ServicesAccessor): void { a.twice(implRef, new Impl()).run(); }
export function givenTwice(a: ServicesAccessor): void { a.both(implRef, implRef).run(); }
export function nested(a: ServicesAccessor): void { a.nested(implRef as never).run(); }
export function orNothing(a: ServicesAccessor): void { a.orNothing(implRef).run(); }
export function anotherParameter(a: ServicesAccessor): void { a.another(implRef).run(); }
export function readFromThis(a: ServicesAccessor & Holder<Impl>): void { a.typed(implRef).run(); }
export function twoSignatures_(a: ServicesAccessor): void { a.over(implRef).run(); }
export function ofTheClass(box: Box<Impl>): void { box.open(implRef).run(); }
export function known(a: ServicesAccessor): void { a.get(implRef).run(); }
`,
    });

    await expectCallsFromUse(dir, [
      call('aClass', GET),
      call('aLocal', GET),
      call('aMember', GET),
      call('aParameter', GET),
      call('aPromise', 'src/services.ts:ServicesAccessor.later'),
      call('alsoAFallback', 'src/services.ts:ServicesAccessor.defaulted'),
      call('anAliasForAnInterface', GET),
      call('anAnnotation', GET),
      call('anArrayOfIt', 'src/services.ts:ServicesAccessor.many'),
      call('anInterfaceForAnAlias', 'src/services.ts:useApi'),
      call('anotherParameter', 'src/services.ts:ServicesAccessor.another'),
      call('anotherUnderItsName', GET),
      call('atAnotherPlace', 'src/services.ts:ServicesAccessor.ofAPairFirst'),
      call('givenTwice', 'src/services.ts:ServicesAccessor.both'),
      call('known', GET),
      call('known', 'src/types.ts:Impl.run'),
      call('madeBehindAnAwait', GET),
      call('madeByACallThatTakesOne', 'src/services.ts:useApi'),
      call('madeForAUnion', GET),
      call('madeForAnArray', GET),
      call('madeForBoth', 'src/services.ts:ServicesAccessor.ofTheSame'),
      call('madeThroughANamespace', GET),
      call('madeTwoWays', GET),
      call('nested', 'src/services.ts:ServicesAccessor.nested'),
      call('noTypeWritten', GET),
      call('notAConstant', GET),
      call('ofAnotherType', GET),
      call('ofTheClass', 'src/services.ts:Box.open'),
      call('orNothing', 'src/services.ts:ServicesAccessor.orNothing'),
      call('readFromThis', 'src/services.ts:ServicesAccessor.typed'),
      call('theWrongPosition', 'src/services.ts:ServicesAccessor.theSecond'),
      call('twoSignaturesOfOneName_', GET),
      call('twoSignatures_', 'src/services.ts:ServicesAccessor.over'),
      call('twoTypeArguments', GET),
      call('typeArgumentWritten', GET),
      call('writtenTwiceOver', 'src/services.ts:ServicesAccessor.twice'),
      call('writtenTwiceOver', 'src/types.ts:Impl'),
    ]);
  });

  // D195. Through an interface or a class the compiler infers the type parameter from the type argument, whatever
  // the type holds. Through an alias it infers from what the alias stands for: nothing where the parameter is not
  // mentioned (the call then returns the parameter's default, or its constraint), and for \`keyof T\` a type no row has.
  it('follows a generic interface or class, with a default or a constraint or neither, and no alias', async () => {
    writeFiles(dir, {
      'src/lib.ts': `export interface Base { read(): void }
export interface Store extends Base { read(): void; store: true }
export interface Fallback { read(): void; fallback: true }
export interface Ref<T> { id: string }
export class Key<T> { id = '' }
export type Token<T> = string | symbol;
export type Shape<T> = { readonly tag: string };
export type Keys<T> = keyof T;
export function createRef<T>(id: string): Ref<T> { return { id }; }
export function createKey<T>(id: string): Key<T> { return new Key<T>(); }
export function createToken<T>(name: string): Token<T> { return name; }
export function createShape<T>(tag: string): Shape<T> { return { tag }; }
export function createKeys<T>(name: string): Keys<T> { return name as never; }
export interface Container {
  bare<T>(ref: Ref<T>): T;
  withDefault<T = Fallback>(ref: Ref<T>): T;
  withConstraint<T extends Base>(ref: Ref<T>): T;
  byKey<T extends Base = Fallback>(key: Key<T>): T;
  tokenBare<T>(token: Token<T>): T;
  tokenDefault<T = Fallback>(token: Token<T>): T;
  tokenConstraint<T extends Base>(token: Token<T>): T;
  shape<T>(shape: Shape<T>): T;
  keys<T>(keys: Keys<T>): T;
}
export const REF = createRef<Store>('store');
export const KEY = createKey<Store>('store');
export const TOKEN = createToken<Store>('store');
export const SHAPE = createShape<Store>('store');
export const KEYS = createKeys<Store>('store');
`,
      'src/use.ts': `import type { Container } from './lib.js';
import { KEY, KEYS, REF, SHAPE, TOKEN } from './lib.js';
export function bare(c: Container): void { c.bare(REF).read(); }
export function byDefault(c: Container): void { c.withDefault(REF).read(); }
export function byConstraint(c: Container): void { c.withConstraint(REF).read(); }
export function aClass(c: Container): void { c.byKey(KEY).read(); }
export function tokenBare(c: Container): void { c.tokenBare(TOKEN).read(); }
export function tokenDefault(c: Container): void { c.tokenDefault(TOKEN).read(); }
export function tokenConstraint(c: Container): void { c.tokenConstraint(TOKEN).read(); }
export function shape(c: Container): void { c.shape(SHAPE).read(); }
export function keys(c: Container): void { c.keys(KEYS).read(); }
`,
    });

    const READ = 'src/lib.ts:Store.read';
    await expectCallsFromUse(dir, [
      call('aClass', 'src/lib.ts:Container.byKey'),
      call('aClass', READ),
      call('bare', 'src/lib.ts:Container.bare'),
      call('bare', READ),
      call('byConstraint', 'src/lib.ts:Container.withConstraint'),
      call('byConstraint', READ),
      call('byDefault', 'src/lib.ts:Container.withDefault'),
      call('byDefault', READ),
      call('keys', 'src/lib.ts:Container.keys'),
      call('shape', 'src/lib.ts:Container.shape'),
      call('tokenBare', 'src/lib.ts:Container.tokenBare'),
      call('tokenConstraint', 'src/lib.ts:Container.tokenConstraint'),
      call('tokenDefault', 'src/lib.ts:Container.tokenDefault'),
    ]);
  });

  it('reads the constant where the name is from: the file itself, a file behind a star, and not past a name the module has', async () => {
    writeFiles(dir, {
      'src/services.ts': SERVICES,
      'src/types.ts': TYPES,
      'src/other.ts': `import { createDecorator } from './services.js';
export interface Elsewhere { run(): void }
export const implRef = createDecorator<Elsewhere>('elsewhere');
`,
      'src/hides.ts': `export * from './types.js';\nexport const implRef = 1;\n`,
      'src/plain.ts': `export const implRef = 2;\n`,
      'src/mixed.ts': `export * from './types.js';\nexport * from './plain.js';\n`,
      'src/hidesByARow.ts': `export * from './types.js';\nexport function implRef(): void {}\n`,
      'src/two.ts': `export * from './types.js';\nexport * from './other.js';\n`,
      'src/named.ts': `export { implRef } from './types.js';\n`,
      'src/use.ts': `import { createDecorator } from './services.js';
import type { ServicesAccessor } from './services.js';
import type { Api } from './types.js';
import { implRef as hidden } from './hides.js';
import { implRef as hiddenByARow } from './hidesByARow.js';
import { implRef as ofTwo } from './two.js';
import { implRef as byName } from './named.js';
import { implRef as ofAMadeAndAPlain } from './mixed.js';
const local = createDecorator<Api>('local');
export const exported = createDecorator<Api>('exported');
export function ofTheFile(a: ServicesAccessor): void { a.get(local).run(); }
export function ofTheFileExported(a: ServicesAccessor): void { a.get(exported).run(); }
export function hiddenByAConstant(a: ServicesAccessor): void { a.get(hidden).run(); }
export function hiddenByAFunction(a: ServicesAccessor): void { a.get(hiddenByARow).run(); }
export function behindTwoStars(a: ServicesAccessor): void { a.get(ofTwo).run(); }
export function reExportedByName(a: ServicesAccessor): void { a.get(byName).run(); }
export function behindAStarWithAPlainOne(a: ServicesAccessor): void { a.get(ofAMadeAndAPlain).run(); }
`,
    });

    await expectCallsFromUse(dir, [
      call(FILE_TOP_LEVEL, 'src/services.ts:createDecorator'),
      call('behindAStarWithAPlainOne', GET),
      call('behindTwoStars', GET),
      call('hiddenByAConstant', GET),
      call('hiddenByAFunction', GET),
      call('ofTheFile', GET),
      call('ofTheFile', RUN),
      call('ofTheFileExported', GET),
      call('ofTheFileExported', RUN),
      call('reExportedByName', GET),
    ]);
  });

  it('agrees over a union whose members take the same argument the same way, and stops where they differ', async () => {
    writeFiles(dir, {
      'src/services.ts': `${SERVICES}export interface Left { get<T>(id: ServiceIdentifier<T>): T }
export interface Same { get<T>(id: ServiceIdentifier<T>): T }
export interface ByAnother { get<T>(id: Other<T>): T }
export interface Constructs { get<T>(type: new () => T): T }
export type Either = Left | Same;
export type Differing = Left | ByAnother;
export type Mixed = Left | Constructs;
`,
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Differing, Either, Mixed } from './services.js';
import { implRef } from './types.js';
export function eitherOfTwo(g: Either): void { g.get(implRef).run(); }
export function eitherOfTwoThatDiffer(g: Differing): void { g.get(implRef).run(); }
export function oneConstructs(g: Mixed): void { g.get(implRef as never).run(); }
`,
    });

    await expectCallsFromUse(dir, [call('eitherOfTwo', 'src/types.ts:Impl.run')]);
  });

  it('resolves the caller again when the constant, the function that made it, the type it was made for, or the function it is given to changes', async () => {
    // Each in a file of its own, so that a file is found by the one thing that changed and by nothing else it holds.
    const files = new Map([
      ['src/generic.ts', `export interface Ref<T> { type: T }\nexport interface Other<T> { type: T }\n`],
      ['src/accessor.ts', `import type { Ref } from './generic.js';\nexport interface Accessor { get<T>(id: Ref<T>): T }\n`],
      ['src/behind.ts', `export * from './generic.js';\n`],
      ['src/maker.ts', `import type { Other, Ref } from './behind.js';\nexport function make<T>(id: string): Ref<T> { return id as never; }\nexport function makeOther<T>(id: string): Other<T> { return id as never; }\n`],
      ['src/types.ts', `export class Impl { run(): void {} }\nexport class Second { run(): void {} }\n`],
      ['src/star.ts', `export * from './types.js';\n`],
      ['src/refs.ts', `import { make } from './maker.js';\nimport type { Impl } from './star.js';\nexport const implRef = make<Impl>('impl');\n`],
      ['src/barrel.ts', `export * from './refs.js';\n`],
      ['src/use.ts', `import type { Accessor } from './accessor.js';\nimport { implRef } from './barrel.js';\nexport function chained(a: Accessor): void { a.get(implRef).run(); }\n`],
      // Imports the constant from its own file: behind no re-export, it is found by the rows its walk read.
      ['src/direct.ts', `import type { Accessor } from './accessor.js';\nimport { implRef } from './refs.js';\nexport function direct(a: Accessor): void { a.get(implRef).run(); }\n`],
    ]);
    writeFiles(dir, Object.fromEntries(files));
    await indexFull(dir);
    const GOT = 'src/accessor.ts:Accessor.get';
    expect(await callsFromUse(dir)).toEqual([call('chained', GOT), call('chained', 'src/types.ts:Impl.run')]);

    const steps: readonly (readonly [string, string, string, readonly string[]])[] = [
      // The constant is made for another type, by another function, and as before.
      ['src/refs.ts', `import type { Impl } from './star.js';`, `import type { Impl, Second } from './star.js';\nimport { makeOther } from './maker.js';`, [call('chained', GOT), call('chained', 'src/types.ts:Impl.run')]],
      ['src/refs.ts', 'make<Impl>', 'make<Second>', [call('chained', GOT), call('chained', 'src/types.ts:Second.run')]],
      ['src/refs.ts', 'make<Second>', 'makeOther<Impl>', [call('chained', GOT)]],
      ['src/refs.ts', 'makeOther<Impl>', 'make<Impl>', [call('chained', GOT), call('chained', 'src/types.ts:Impl.run')]],
      // The function that made it returns another generic type, and the first again.
      ['src/maker.ts', 'export function make<T>(id: string): Ref<T>', 'export function make<T>(id: string): Other<T>', [call('chained', GOT)]],
      ['src/maker.ts', 'export function make<T>(id: string): Other<T>', 'export function make<T>(id: string): Ref<T>', [call('chained', GOT), call('chained', 'src/types.ts:Impl.run')]],
      // The file of the type it was made for is written again.
      ['src/types.ts', 'export class Impl { run(): void {} }', 'export class Impl { run(): void {} stop(): void {} }', [call('chained', GOT), call('chained', 'src/types.ts:Impl.run')]],
      // The type's name comes to mean another row to the constant's file, which is not written.
      ['src/star.ts', `export * from './types.js';\n`, `export * from './types.js';\nexport class Impl { run(): void {} }\n`, [call('chained', GOT), call('chained', 'src/star.ts:Impl.run')]],
      ['src/star.ts', `export class Impl { run(): void {} }\n`, '', [call('chained', GOT), call('chained', 'src/types.ts:Impl.run')]],
      // The generic type's name comes to mean another row to the function's file, which is not written.
      ['src/behind.ts', `export * from './generic.js';\n`, `export * from './generic.js';\nexport interface Ref<T> { type: T }\n`, [call('chained', GOT)]],
      ['src/behind.ts', `export interface Ref<T> { type: T }\n`, '', [call('chained', GOT), call('chained', 'src/types.ts:Impl.run')]],
      // The generic type becomes an alias, which is not read, and an interface again. No file that names it is written.
      ['src/generic.ts', 'export interface Ref<T> { type: T }', 'export type Ref<T> = { type: T };', [call('chained', GOT)]],
      ['src/generic.ts', 'export type Ref<T> = { type: T };', 'export interface Ref<T> { type: T }', [call('chained', GOT), call('chained', 'src/types.ts:Impl.run')]],
      // The function it is given to takes another generic type, and the first again.
      ['src/accessor.ts', 'get<T>(id: Ref<T>): T', 'get<T>(id: Ref<T[]>): T', [call('chained', GOT)]],
      ['src/accessor.ts', 'get<T>(id: Ref<T[]>): T', 'get<T>(id: Ref<T>): T', [call('chained', GOT), call('chained', 'src/types.ts:Impl.run')]],
      // The constant is no longer made by a call.
      ['src/refs.ts', `make<Impl>('impl')`, `1`, [call('chained', GOT)]],
    ];
    for (const [file, from, to, expected] of steps) {
      const before = files.get(file) ?? '';
      expect(before).toContain(from);
      files.set(file, before.replace(from, to));
      editFile(dir, file, files.get(file) ?? '');
      await indexIncremental(dir);

      await expectGraphEqualsFullIndex(dir);
      expect(await callsFromUse(dir)).toEqual([...expected].sort());
    }
    // Every step indexes the project twice, once to compare with. The default limit of 5 s is one
    // this passes alone and not beside the rest of the suite on a loaded machine (D200).
  }, 30_000);

  it('resolves the caller again when the place of the type argument moves, in the function that made the constant or in the one it is given to', async () => {
    const files = new Map([
      ['src/generic.ts', `export interface Pair<A, B> { a: A; b: B }\n`],
      ['src/accessor.ts', `import type { Pair } from './generic.js';\nexport interface Accessor { get<T>(id: Pair<T, string>): T }\n`],
      ['src/maker.ts', `import type { Pair } from './generic.js';\nexport function make<T>(id: string): Pair<T, string> { return id as never; }\n`],
      ['src/types.ts', `export class Impl { run(): void {} }\n`],
      ['src/refs.ts', `import { make } from './maker.js';\nimport type { Impl } from './types.js';\nexport const implRef = make<Impl>('impl');\n`],
      ['src/use.ts', `import type { Accessor } from './accessor.js';\nimport { implRef } from './refs.js';\nexport function chained(a: Accessor): void { a.get(implRef).run(); }\n`],
    ]);
    writeFiles(dir, Object.fromEntries(files));
    await indexFull(dir);
    const GOT = 'src/accessor.ts:Accessor.get';
    const FOLLOWED = [call('chained', GOT), call('chained', 'src/types.ts:Impl.run')];
    expect(await callsFromUse(dir)).toEqual(FOLLOWED);

    const steps: readonly (readonly [string, string, string, readonly string[]])[] = [
      ['src/maker.ts', 'Pair<T, string>', 'Pair<string, T>', [call('chained', GOT)]],
      ['src/accessor.ts', 'Pair<T, string>', 'Pair<string, T>', FOLLOWED],
      ['src/maker.ts', 'Pair<string, T>', 'Pair<T, string>', [call('chained', GOT)]],
      ['src/accessor.ts', 'Pair<string, T>', 'Pair<T, string>', FOLLOWED],
    ];
    for (const [file, from, to, expected] of steps) {
      const before = files.get(file) ?? '';
      expect(before).toContain(from);
      files.set(file, before.replace(from, to));
      editFile(dir, file, files.get(file) ?? '');
      await indexIncremental(dir);

      await expectGraphEqualsFullIndex(dir);
      expect(await callsFromUse(dir)).toEqual([...expected].sort());
    }
  });
});
