import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configFor, dumpGraph, editFile, expectGraphEqualsFullIndex, expectMemberTypes, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on what a generic call returns, where the call's type is
// the class it is given (`Container.get(Tool).run()` with
// `get<T>(type: new () => T): T`): checker-widening, stage 4 of the member
// types.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other extends Tool { override run(): void {} }
export class Plain extends Tool {}
export abstract class Abstract { abstract run(): void; }
export class Holder { tool!: Tool; }
export function notAClass(): void {}
export const aConstant = new Tool();
export interface Shape { run(): void }
export const Shape = { key: 'shape' };
`;
const FOREIGN = `export type Foreign<T> = new () => T;
`;
const DI = `import type { Foreign } from './foreign.js';
export type Constructable<T = unknown> = new (...args: any[]) => T;
export type AbstractConstructable<T = unknown> = abstract new (...args: unknown[]) => T;
export type ServiceIdentifier<T = unknown> = Constructable<T> | AbstractConstructable<T>;
type Renamed<U> = (ServiceIdentifier<U>);
type NotOne<T> = Constructable<T> | string;
type Fixed<T> = new () => Tool;
type Two<A, B> = new (a: A) => B;
declare class Tool { run(): void }
export class ContainerClass {
  get<T>(type: ServiceIdentifier<T>): T { return new (type as Constructable<T>)(); }
  direct<T>(type: new () => T): T { return new type(); }
  abstractly<T>(type: abstract new () => T): T { return type as never; }
  second<T extends object>(name: string, type: Constructable<T>): T { return new type(name); }
  renamed<T>(type: Renamed<T>): T { return type as never; }
  optional<T>(type?: Constructable<T>): T { return type as never; }
  static make<T>(type: Constructable<T>): T { return new type(); }
  itself<T>(value: T): T { return value; }
  twice<T>(type: Constructable<T>, fallback: T): T { return fallback; }
  another<T, U>(type: Constructable<U>): T { return type as never; }
  many<T>(type: Constructable<T>): T[] { return []; }
  later<T>(type: Constructable<T>): Promise<T> { return type as never; }
  notOne<T>(type: NotOne<T>): T { return type as never; }
  fixed<T>(type: Fixed<T>): T { return type as never; }
  two<T>(type: Two<T, T>): T { return type as never; }
  foreign<T>(type: Foreign<T>): T { return new type(); }
  rest<T>(...types: Constructable<T>[]): T { return types as never; }
  afterRest<T>(type: Constructable<T>, ...more: string[]): T { return new type(more); }
  over<T>(type: Constructable<T>): T;
  over(type: string): Tool;
  over(type: unknown): unknown { return type; }
  shadowed<T>(type: new <T>() => T): T { return type as never; }
}
export class Box<T> {
  open(type: Constructable<T>): T { return new type(); }
}
export const Container = new ContainerClass();
export function make<T>(type: Constructable<T>): T { return new type(); }
export const arrow = <T>(type: Constructable<T>): T => new type();
`;
const STORED = [
  'src/di.ts:ContainerClass.abstractly() is what argument 0 constructs',
  'src/di.ts:ContainerClass.afterRest() is what argument 0 constructs',
  'src/di.ts:ContainerClass.direct() is what argument 0 constructs',
  'src/di.ts:ContainerClass.get() is what argument 0 constructs',
  'src/di.ts:ContainerClass.optional() is what argument 0 constructs',
  'src/di.ts:ContainerClass.renamed() is what argument 0 constructs',
  'src/di.ts:ContainerClass.second() is what argument 1 constructs',
  'src/di.ts:arrow() is what argument 0 constructs',
  'src/di.ts:make() is what argument 0 constructs',
  'static src/di.ts:ContainerClass.make() is what argument 0 constructs',
];
const RUN = 'src/types.ts:Tool.run';
const call = (from: string, to: string): string => `POTENTIAL_CALL src/use.ts:${from} -> ${to}`;

/** The calls stored from `src/use.ts`, as the graph stands. The library's own calls are not what is asked about. */
async function callsFromUse(dir: string): Promise<readonly string[]> {
  const dump = await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
  return dump.edges.filter((line) => line.startsWith('POTENTIAL_CALL src/use.ts:'));
}

/** Runs a full index and requires the calls from `src/use.ts` to be `expected`, no more and no fewer. */
async function expectCallsFromUse(dir: string, expected: readonly string[]): Promise<void> {
  await indexFull(dir);
  expect(await callsFromUse(dir)).toEqual([...expected].sort());
}

describe('a call on what a generic call returns, by the class it is given', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('constructed-argument-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores which argument says what a call returns, for a function that returns what one parameter constructs', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/foreign.ts': FOREIGN, 'src/di.ts': DI });

    // An alias that is no constructor of `T` alone is a generic type of `T` all the same (stage 5).
    await expectMemberTypes(dir, [
      ...STORED,
      // Returns the value it is given, not what that constructs (stage 6).
      'src/di.ts:ContainerClass.itself() is argument 0 itself',
      'src/types.ts:Holder.tool is src/types.ts:Tool',
      'src/di.ts:ContainerClass.fixed() is what argument 0 carries, as src/di.ts:Fixed at 0',
      'src/di.ts:ContainerClass.foreign() is what argument 0 carries, as src/foreign.ts:Foreign at 0',
      'src/di.ts:ContainerClass.notOne() is what argument 0 carries, as src/di.ts:NotOne at 0',
    ]);
  });

  it('follows the call to the class written as that argument', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/foreign.ts': FOREIGN,
      'src/di.ts': DI,
      'src/barrel.ts': `export * from './types.js';\n`,
      'src/use.ts': `import { Container, ContainerClass, arrow, make } from './di.js';
import { Abstract, Holder, Other, Plain, Tool, Tool as Renamed } from './types.js';
import { Tool as ThroughABarrel } from './barrel.js';
class Local { go(): void {} }
export function chained(): void { Container.get(Tool).run(); }
export function aConstant(): void { const t = Container.get(Tool); t.run(); }
export function aClassBelow(): void { Container.get(Other).run(); }
export function inherited(): void { Container.get(Plain).run(); }
export function anAbstractClass(): void { Container.get(Abstract).run(); }
export function ofTheFile(): void { Container.get(Local).go(); }
export function underAnotherName(): void { Container.get(Renamed).run(); }
export function throughABarrel(): void { Container.get(ThroughABarrel).run(); }
export function thenAField(): void { Container.get(Holder).tool.run(); }
export function written(): void { Container.direct(Tool).run(); }
export function writtenAbstract(): void { Container.abstractly(Abstract).run(); }
export function theSecond(): void { Container.second('a', Tool).run(); }
export function anAlias(): void { Container.renamed(Tool).run(); }
export function optional(): void { Container.optional(Tool).run(); }
export function beforeARest(): void { Container.afterRest(Tool, 'a').run(); }
export function aStatic(): void { ContainerClass.make(Tool).run(); }
export function aFunction(): void { make(Tool).run(); }
export function anArrow(): void { arrow(Tool).run(); }
export function aParameter(c: ContainerClass): void { c.get(Tool).run(); }
export function parenthesized(): void { (Container.get(Tool)).run(); }
export async function takenFromAnImport(): Promise<void> { const { Other: Taken } = await import('./types.js'); Container.get(Taken).run(); }
`,
    });

    await expectCallsFromUse(dir, [
        call('aClassBelow', 'src/di.ts:ContainerClass.get'),
        call('aClassBelow', 'src/types.ts:Other.run'),
        call('aConstant', 'src/di.ts:ContainerClass.get'),
        call('aConstant', RUN),
        call('aFunction', 'src/di.ts:make'),
        call('aFunction', RUN),
        call('aParameter', 'src/di.ts:ContainerClass.get'),
        call('aParameter', RUN),
        call('aStatic', 'src/di.ts:ContainerClass.make'),
        call('aStatic', RUN),
        call('anAbstractClass', 'src/di.ts:ContainerClass.get'),
        call('anAbstractClass', 'src/types.ts:Abstract.run'),
        call('anAlias', 'src/di.ts:ContainerClass.renamed'),
        call('anAlias', RUN),
        call('anArrow', 'src/di.ts:arrow'),
        call('anArrow', RUN),
        call('beforeARest', 'src/di.ts:ContainerClass.afterRest'),
        call('beforeARest', RUN),
        call('chained', 'src/di.ts:ContainerClass.get'),
        call('chained', RUN),
        call('inherited', 'src/di.ts:ContainerClass.get'),
        call('inherited', RUN),
        call('ofTheFile', 'src/di.ts:ContainerClass.get'),
        call('ofTheFile', 'src/use.ts:Local.go'),
        call('optional', 'src/di.ts:ContainerClass.optional'),
        call('optional', RUN),
        call('parenthesized', 'src/di.ts:ContainerClass.get'),
        call('parenthesized', RUN),
        call('takenFromAnImport', 'src/di.ts:ContainerClass.get'),
        call('takenFromAnImport', 'src/types.ts:Other.run'),
        call('theSecond', 'src/di.ts:ContainerClass.second'),
        call('theSecond', RUN),
        call('thenAField', 'src/di.ts:ContainerClass.get'),
        call('thenAField', RUN),
        call('throughABarrel', 'src/di.ts:ContainerClass.get'),
        call('throughABarrel', RUN),
        call('underAnotherName', 'src/di.ts:ContainerClass.get'),
        call('underAnotherName', RUN),
        call('written', 'src/di.ts:ContainerClass.direct'),
        call('written', RUN),
        call('writtenAbstract', 'src/di.ts:ContainerClass.abstractly'),
        call('writtenAbstract', 'src/types.ts:Abstract.run'),
    ]);
  });

  it('stores no edge where the call does not say which class, or the function does not return what it constructs', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/foreign.ts': FOREIGN,
      'src/di.ts': DI,
      'src/use.ts': `import { Box, Container, make } from './di.js';
import * as types from './types.js';
import { Other, Shape, Tool, aConstant, notAClass } from './types.js';
export function typeArgumentWritten(): void { Container.get<Tool>(Other).run(); }
export function aParameter(Tool: typeof Other): void { Container.get(Tool).run(); }
export function aLocal(): void { const Tool = Other; Container.get(Tool).run(); }
export function aNestedParameter(): void { [Other].forEach((Tool) => { Container.get(Tool).run(); }); }
export function aMember(): void { Container.get(types.Tool).run(); }
export function aSpread(): void { const all = [Tool] as const; Container.get(...all).run(); }
export function afterASpread(): void { const all = ['a'] as const; Container.second(...all, Tool).run(); }
export function aFunction(): void { Container.get(notAClass as never).run(); }
export function aFunctionBare(): void { Container.get(notAClass).run(); }
export function aConstantGiven(): void { Container.get(aConstant as never).run(); }
export function aConstantBare(): void { Container.get(aConstant).run(); }
export function anInterfaceBesideAConstant(): void { Container.get(Shape).run(); }
export function notGiven(): void { Container.get().run(); }
export function theWrongPosition(): void { Container.second(Tool, 'a').run(); }
export function theClassItself(): void { Container.itself(Tool).run(); }
export function writtenTwice(): void { Container.twice(Tool, new Other()).run(); }
export function anotherParameter(): void { Container.another(Tool).run(); }
export function anArray(): void { Container.many(Tool).run(); }
export function aPromise(): void { Container.later(Tool).run(); }
export function aUnionWithAnother(): void { Container.notOne(Tool).run(); }
export function aFixedAlias(): void { Container.fixed(Tool).run(); }
export function anAliasOfTwo(): void { Container.two(Tool).run(); }
export function anAliasOfAnotherFile(): void { Container.foreign(Tool).run(); }
export function aRest(): void { Container.rest(Tool).run(); }
export function twoSignatures(): void { Container.over(Tool).run(); }
export function aShadowedParameter(): void { Container.shadowed(Tool).run(); }
export function ofTheClass(box: Box<Tool>): void { box.open(Tool).run(); }
export function aLocalFunction(): void { const make = (c: unknown): Other => c as Other; make(Tool).run(); }
export function known(): void { make(Tool).run(); }
`,
    });

    await expectCallsFromUse(dir, [
      call('aConstantBare', 'src/di.ts:ContainerClass.get'),
      call('aConstantGiven', 'src/di.ts:ContainerClass.get'),
      call('aFixedAlias', 'src/di.ts:ContainerClass.fixed'),
      call('aFunction', 'src/di.ts:ContainerClass.get'),
      call('aFunctionBare', 'src/di.ts:ContainerClass.get'),
      call('aLocal', 'src/di.ts:ContainerClass.get'),
      call('aMember', 'src/di.ts:ContainerClass.get'),
      call('aNestedParameter', 'src/di.ts:ContainerClass.get'),
      call('aParameter', 'src/di.ts:ContainerClass.get'),
      call('aPromise', 'src/di.ts:ContainerClass.later'),
      call('aRest', 'src/di.ts:ContainerClass.rest'),
      call('aShadowedParameter', 'src/di.ts:ContainerClass.shadowed'),
      call('aSpread', 'src/di.ts:ContainerClass.get'),
      call('aUnionWithAnother', 'src/di.ts:ContainerClass.notOne'),
      call('afterASpread', 'src/di.ts:ContainerClass.second'),
      call('anAliasOfAnotherFile', 'src/di.ts:ContainerClass.foreign'),
      call('anAliasOfTwo', 'src/di.ts:ContainerClass.two'),
      call('anArray', 'src/di.ts:ContainerClass.many'),
      call('anInterfaceBesideAConstant', 'src/di.ts:ContainerClass.get'),
      call('anotherParameter', 'src/di.ts:ContainerClass.another'),
      call('known', 'src/di.ts:make'),
      call('known', RUN),
      call('notGiven', 'src/di.ts:ContainerClass.get'),
      call('ofTheClass', 'src/di.ts:Box.open'),
      call('theClassItself', 'src/di.ts:ContainerClass.itself'),
      call('theWrongPosition', 'src/di.ts:ContainerClass.second'),
      call('twoSignatures', 'src/di.ts:ContainerClass.over'),
      call('typeArgumentWritten', 'src/di.ts:ContainerClass.get'),
      call('writtenTwice', 'src/di.ts:ContainerClass.twice'),
      call('writtenTwice', 'src/types.ts:Other'),
    ]);
  });

  it('reads the function where it is declared: a signature, a class above, a field that holds the container', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/di.ts': `export type Constructable<T> = new () => T;
export interface Getter { get<T>(type: Constructable<T>): T; later<T>(type: Constructable<T>): Promise<T> }
export abstract class Base { abstract get<T>(type: Constructable<T>): T; }
export class Below extends Base { get<T>(type: Constructable<T>): T { return new type(); } }
export class Inherits extends Below {}
export class Overrides extends Below { override get<T>(type: Constructable<T>): never { throw new Error(String(type)); } }
export class Left { get<T>(type: Constructable<T>): T { return new type(); } }
export class Right { get<T>(name: string, type: Constructable<T>): T { return new type(); } }
export class Same { get<T>(type: Constructable<T>): T { return new type(); } }
export class TakesItself { make<T>(type: new (inner: T) => T): T { return type as never; } }
`,
      'src/use.ts': `import type { Base, Getter, Inherits, Left, Overrides, Right, Same, TakesItself } from './di.js';
import { Tool } from './types.js';
export class Holder {
  constructor(private readonly getter: Getter) {}
  ofAField(): void { this.getter.get(Tool).run(); }
}
export function aSignature(g: Getter): void { g.get(Tool).run(); }
export function anAbstractMethod(b: Base): void { b.get(Tool).run(); }
export function aClassAbove(i: Inherits): void { i.get(Tool).run(); }
export async function awaited(g: Getter): Promise<void> { (await g.get(Tool)).run(); }
export function eitherOfTwo(g: Left | Same): void { g.get(Tool).run(); }
export function eitherOfTwoThatDiffer(g: Left | Right): void { g.get(Tool).run(); }
export function overridden(o: Overrides): void { o.get(Tool).run(); }
export function aPromiseOfIt(g: Getter): void { g.later(Tool).run(); }
export function constructedFromItself(t: TakesItself): void { t.make(Tool).run(); }
`,
    });

    await expectCallsFromUse(dir, [
      call('Holder.ofAField', 'src/di.ts:Getter.get'),
      call('Holder.ofAField', RUN),
      call('aClassAbove', 'src/di.ts:Below.get'),
      call('aClassAbove', RUN),
      call('aPromiseOfIt', 'src/di.ts:Getter.later'),
      call('aSignature', 'src/di.ts:Getter.get'),
      call('aSignature', RUN),
      call('anAbstractMethod', 'src/di.ts:Base.get'),
      call('anAbstractMethod', RUN),
      call('awaited', 'src/di.ts:Getter.get'),
      call('awaited', RUN),
      call('constructedFromItself', 'src/di.ts:TakesItself.make'),
      call('overridden', 'src/di.ts:Overrides.get'),
    ]);
  });

  it('stores no edge where the parameter is read from something else as well (D194), or the function is called two ways', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES + 'export class Wrapper { run(): void {} }\nexport class Different { run(): void {} }\n',
      'src/di.ts': `import type { Different, Tool, Wrapper } from './types.js';
export type Constructable<T> = new () => T;
export class Typed<U> { held!: U; get<T>(this: Typed<T>, type: Constructable<T>): T { return new type(); } }
export interface Signed<U> { held: U; get<T>(this: Signed<T>, type: Constructable<T>): T }
export class Plain { get<T>(this: Plain, type: Constructable<T>): T { return new type(); } }
export class Defaulted { get<T>(type: Constructable<T>, fallback = undefined as unknown as T): T { return fallback ?? new type(); } }
export class Twice { both<T>(a: Constructable<T>, b: Constructable<T>): T { return new a() ?? new b(); } }
export class Box<T> { open<U>(type: Constructable<T>, other?: U): T { void other; return new type(); } }
export function make<T extends Tool>(type: Constructable<T>): T;
export function make(type: Constructable<Different>): Wrapper;
export function make(type: Constructable<unknown>): unknown { return new type(); }
export class Left { get<T>(type: Constructable<T>): T { return new type(); } }
export class Same { get<T>(type: Constructable<T>): T { return new type(); } }
export class Second { get<T>(name: string, type: Constructable<T>): T { void name; return new type(); } }
export type Either = Left | Same;
export type Differing = Left | Second;
`,
      'src/use.ts': `import type { Box, Defaulted, Differing, Either, Plain, Signed, Twice, Typed } from './di.js';
import { make } from './di.js';
import { Different, Other, Tool } from './types.js';
export function aThisParameter(t: Typed<Tool>): void { t.get(Other).run(); }
export function aThisParameterOfASignature(t: Signed<Tool>): void { t.get(Other).run(); }
export function aThisParameterWithoutIt(p: Plain): void { p.get(Other).run(); }
export function aDefault(d: Defaulted): void { d.get(Other, new Tool()).run(); }
export function twoThatConstruct(t: Twice): void { t.both(Tool, Other).run(); }
export function theClassParameter(box: Box<Tool>): void { box.open(Other).run(); }
export function twoSignatures(): void { make(Different).run(); }
export function eitherOfAnAlias(e: Either): void { e.get(Other).run(); }
export function eitherOfAnAliasThatDiffer(e: Differing): void { e.get(Other).run(); }
`,
    });

    await expectCallsFromUse(dir, [
      call('aDefault', 'src/di.ts:Defaulted.get'),
      call('aDefault', 'src/types.ts:Tool'),
      call('aThisParameter', 'src/di.ts:Typed.get'),
      call('aThisParameterOfASignature', 'src/di.ts:Signed.get'),
      call('aThisParameterWithoutIt', 'src/di.ts:Plain.get'),
      call('aThisParameterWithoutIt', 'src/types.ts:Other.run'),
      call('eitherOfAnAlias', 'src/types.ts:Other.run'),
      call('theClassParameter', 'src/di.ts:Box.open'),
      call('twoSignatures', 'src/di.ts:make'),
      call('twoThatConstruct', 'src/di.ts:Twice.both'),
    ]);
  });

  it('places the call again when the class given comes to be behind a barrel', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/given.ts': `export const unrelated = 1;\n`,
      'src/barrel.ts': `export * from './given.js';\n`,
      'src/di.ts': `export type Constructable<T> = new () => T;\nexport class ContainerClass { get<T>(type: Constructable<T>): T { return new type(); } }\nexport const Container = new ContainerClass();\n`,
      'src/use.ts': `import { Container } from './di.js';\nimport { Given } from './barrel.js';\nexport function chained(): void { Container.get(Given).run(); }\n`,
    });
    await indexFull(dir);
    expect(await callsFromUse(dir)).toEqual([call('chained', 'src/di.ts:ContainerClass.get')]);

    editFile(dir, 'src/given.ts', `export class Given { run(): void {} }\n`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await callsFromUse(dir)).toEqual([call('chained', 'src/di.ts:ContainerClass.get'), call('chained', 'src/given.ts:Given.run')]);

    editFile(dir, 'src/barrel.ts', `export * from './types.js';\nexport { Tool as Given } from './types.js';\n`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await callsFromUse(dir)).toEqual([call('chained', 'src/di.ts:ContainerClass.get'), call('chained', RUN)]);
  });

  it('places the call again when the class given, the function, or the name comes to be another', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/given.ts': `import { Tool } from './types.js';\nexport class Given extends Tool {}\n`,
      'src/di.ts': `export type Constructable<T> = new () => T;\nexport class ContainerClass { get<T>(type: Constructable<T>): T { return new type(); } }\nexport const Container = new ContainerClass();\n`,
      'src/use.ts': `import { Container } from './di.js';\nimport { Given } from './given.js';\nexport function chained(): void { Container.get(Given).run(); }\nexport function aConstant(): void { const g = Container.get(Given); g.run(); }\n`,
    });
    await indexFull(dir);
    const to = (target: string): string[] => [
      call('aConstant', 'src/di.ts:ContainerClass.get'),
      ...(target === '' ? [] : [call('aConstant', target)]),
      call('chained', 'src/di.ts:ContainerClass.get'),
      ...(target === '' ? [] : [call('chained', target)]),
    ];
    const step = async (path: string, content: string, target: string): Promise<void> => {
      editFile(dir, path, content);
      await indexIncremental(dir);
      await expectGraphEqualsFullIndex(dir);
      expect(await callsFromUse(dir)).toEqual(to(target).sort());
    };
    expect(await callsFromUse(dir)).toEqual(to(RUN).sort());

    // The class given comes to declare the method itself.
    await step('src/given.ts', `import { Tool } from './types.js';\nexport class Given extends Tool { override run(): void {} }\n`, 'src/given.ts:Given.run');
    // It comes to be a function of the same name, and a class again.
    await step('src/given.ts', `export function Given(): void {}\n`, '');
    await step('src/given.ts', `export class Given { run(): void {} }\n`, 'src/given.ts:Given.run');
    // It comes to be a constant, which has no row.
    await step('src/given.ts', `export const Given = class { run(): void {} };\n`, '');
    await step('src/given.ts', `import { Tool } from './types.js';\nexport class Given extends Tool {}\n`, RUN);
    // The function comes to take the class in another position, then to return something else.
    await step('src/di.ts', `export type Constructable<T> = new () => T;\nexport class ContainerClass { get<T>(name: string | Constructable<T>, type?: Constructable<T>): T { return name as never; } }\nexport const Container = new ContainerClass();\n`, '');
    await step('src/di.ts', `export type Constructable<T> = new () => T;\nexport class ContainerClass { get<T>(type: Constructable<T>): T { return new type(); } }\nexport const Container = new ContainerClass();\n`, RUN);
    await step('src/di.ts', `import { Other } from './types.js';\nexport type Constructable<T> = new () => T;\nexport class ContainerClass { get<T>(type: Constructable<T>): Other { return type as never; } }\nexport const Container = new ContainerClass();\n`, 'src/types.ts:Other.run');
    // The alias comes to construct something that is not the parameter.
    await step('src/di.ts', `export type Constructable<T> = new () => string;\nexport class ContainerClass { get<T>(type: Constructable<T>): T { return type as never; } }\nexport const Container = new ContainerClass();\n`, '');
    await step('src/di.ts', `export type Constructable<T> = new () => T;\nexport class ContainerClass { get<T>(type: Constructable<T>): T { return new type(); } }\nexport const Container = new ContainerClass();\n`, RUN);
    // The method above the class given changes where the class does not.
    await step('src/types.ts', TYPES.replace('export class Tool { run(): void {} }', 'export class Base { run(): void {} }\nexport class Tool extends Base {}'), 'src/types.ts:Base.run');
    // Every step indexes the project twice, once to compare with. The default limit of 5 s is one
    // this passes alone and not beside the rest of the suite on a loaded machine (D200).
  }, 30_000);
});
