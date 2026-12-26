import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FILE_TOP_LEVEL } from '../../ast/types.js';
import { configFor, dumpGraph, editFile, expectGraphEqualsFullIndex, expectMemberTypes, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on what a generic call returns, where the call returns the
// value it is given and that value is written `new X(…)`
// (`this._register(new Emitter()).fire()` with `_register<T>(o: T): T`):
// checker-widening, stage 6 of the member types.
// ---------------------------------------------------------------------------

const TYPES = `export class Emitter { fire(): void {} static of(): void {} get event(): () => void { return () => {}; } listen = (): void => {}; }
export class Loud extends Emitter { override fire(): void {} }
export class Quiet extends Emitter {}
export class Typed<T> { fire(): void {} held!: T; }
export class Holder { emitter!: Emitter; }
export function notAClass(): void {}
export interface Shape { fire(): void }
export const aConstant = new Emitter();
export namespace Inner { export class Emitter { fire(): void {} } }
export interface Built { fire(): void }
export const Built: new () => Emitter = Emitter;
`;
const LIB = `export class Store {
  add<T extends object>(o: T): T { return o; }
}
export class Disposable {
  protected readonly _store = new Store();
  protected _register<T extends object>(o: T): T { return this._store.add(o); }
  second<T>(name: string, o: T): T { void name; return o; }
  optional<T>(o?: T): T { return o as T; }
  beforeARest<T>(o: T, ...more: string[]): T { void more; return o; }
  static keep<T>(o: T): T { return o; }
  both<T>(o: T, other: T): T { return o ?? other; }
  defaulted<T>(o: T, fallback = undefined as unknown as T): T { return o ?? fallback; }
  inAnother<T>(o: T, others: T[]): T { void others; return o; }
  aThis<T>(this: Carrier<T>, o: T): T { return o; }
  fluent<T>(this: T, o: object): T { void o; return this; }
  many<T>(o: T): T[] { return [o]; }
  later<T>(o: T): Promise<T> { return Promise.resolve(o); }
  rest<T>(...o: T[]): T { return o[0] as T; }
  anArray<T>(o: T[]): T { return o[0] as T; }
  another<T, U>(o: U): T { return o as never; }
  shadowed<T>(o: <T>(inner: T) => void): T { return o as never; }
  over<T>(o: T): T;
  over(o: string): string;
  over(o: unknown): unknown { return o; }
}
export interface Carrier<T> { held: T }
export class Box<T> {
  put(o: T): T { return o; }
}
export interface Registry { register<T>(o: T): T }
export function keep<T>(o: T): T { return o; }
export const arrow = <T>(o: T): T => o;
`;
const STORED = [
  'src/lib.ts:Disposable._register() is argument 0 itself',
  'src/lib.ts:Disposable._store is src/lib.ts:Store',
  'src/lib.ts:Disposable.beforeARest() is argument 0 itself',
  'src/lib.ts:Disposable.optional() is argument 0 itself',
  'src/lib.ts:Disposable.second() is argument 1 itself',
  'src/lib.ts:Registry.register() is argument 0 itself',
  'src/lib.ts:Store.add() is argument 0 itself',
  'src/lib.ts:arrow() is argument 0 itself',
  'src/lib.ts:keep() is argument 0 itself',
  'static src/lib.ts:Disposable.keep() is argument 0 itself',
];
const FIRE = 'src/types.ts:Emitter.fire';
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

describe('a call on what a generic call returns, by the value it is given', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('given-argument-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores which argument a call returns, for a function declared to return one parameter as it is', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/lib.ts': LIB });

    await expectMemberTypes(dir, [...STORED, 'src/types.ts:Holder.emitter is src/types.ts:Emitter']);
  });

  it('follows the call to the class the argument constructs', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/lib.ts': LIB,
      'src/barrel.ts': `export * from './types.js';\n`,
      'src/use.ts': `import { Disposable, Store, arrow, keep } from './lib.js';
import type { Registry } from './lib.js';
import { Emitter, Emitter as Renamed, Holder, Loud, Quiet, Typed } from './types.js';
import { Emitter as ThroughABarrel } from './barrel.js';
class Local { go(): void {} }
export class Widget extends Disposable {
  private readonly _onDid = this._register(new Emitter());
  private readonly _typed = this._register(new Typed<string>());
  private readonly _viaStore = this._store.add(new Loud());
  aField(): void { this._onDid.fire(); }
  aFieldOfAGenericClass(): void { this._typed.fire(); }
  aFieldSetThroughAField(): void { this._viaStore.fire(); }
  chained(): void { this._register(new Emitter()).fire(); }
  aConstant(): void { const e = this._register(new Emitter()); e.fire(); }
  aConstantThroughAField(): void { const e = this._store.add(new Emitter()); e.fire(); }
}
export function aClassBelow(s: Store): void { s.add(new Loud()).fire(); }
export function inherited(s: Store): void { s.add(new Quiet()).fire(); }
export function ofTheFile(s: Store): void { s.add(new Local()).go(); }
export function underAnotherName(s: Store): void { s.add(new Renamed()).fire(); }
export function throughABarrel(s: Store): void { s.add(new ThroughABarrel()).fire(); }
export function thenAField(s: Store): void { s.add(new Holder()).emitter.fire(); }
export function theSecond(d: Disposable): void { d.second('a', new Emitter()).fire(); }
export function optional(d: Disposable): void { d.optional(new Emitter()).fire(); }
export function beforeARest(d: Disposable): void { d.beforeARest(new Emitter(), 'a').fire(); }
export function aStatic(): void { Disposable.keep(new Emitter()).fire(); }
export function aFunction(): void { keep(new Emitter()).fire(); }
export function anArrow(): void { arrow(new Emitter()).fire(); }
export function aSignature(r: Registry): void { r.register(new Emitter()).fire(); }
export function parenthesized(s: Store): void { (s.add(new Emitter())).fire(); }
export async function awaited(): Promise<void> { (await keep(new Emitter())).fire(); }
export function withArguments(s: Store): void { s.add(new Typed<number>()).fire(); }
export function nested(s: Store): void { s.add(keep(new Emitter())); s.add(s.add(new Emitter())).fire(); }
`,
    });

    await expectCallsFromUse(dir, [
      call('Widget', 'src/lib.ts:Disposable._register'),
      call('Widget', 'src/types.ts:Emitter'),
      call('Widget', 'src/types.ts:Typed'),
      call('Widget', 'src/lib.ts:Store.add'),
      call('Widget', 'src/types.ts:Loud'),
      call('Widget.aField', FIRE),
      call('Widget.aFieldOfAGenericClass', 'src/types.ts:Typed.fire'),
      call('Widget.aFieldSetThroughAField', 'src/types.ts:Loud.fire'),
      call('Widget.chained', 'src/lib.ts:Disposable._register'),
      call('Widget.chained', 'src/types.ts:Emitter'),
      call('Widget.chained', FIRE),
      call('Widget.aConstant', 'src/lib.ts:Disposable._register'),
      call('Widget.aConstant', 'src/types.ts:Emitter'),
      call('Widget.aConstant', FIRE),
      call('Widget.aConstantThroughAField', 'src/lib.ts:Store.add'),
      call('Widget.aConstantThroughAField', 'src/types.ts:Emitter'),
      call('Widget.aConstantThroughAField', FIRE),
      call('aClassBelow', 'src/lib.ts:Store.add'),
      call('aClassBelow', 'src/types.ts:Loud'),
      call('aClassBelow', 'src/types.ts:Loud.fire'),
      call('inherited', 'src/lib.ts:Store.add'),
      call('inherited', 'src/types.ts:Quiet'),
      call('inherited', FIRE),
      call('ofTheFile', 'src/lib.ts:Store.add'),
      call('ofTheFile', 'src/use.ts:Local'),
      call('ofTheFile', 'src/use.ts:Local.go'),
      call('underAnotherName', 'src/lib.ts:Store.add'),
      call('underAnotherName', 'src/types.ts:Emitter'),
      call('underAnotherName', FIRE),
      call('throughABarrel', 'src/lib.ts:Store.add'),
      call('throughABarrel', 'src/types.ts:Emitter'),
      call('throughABarrel', FIRE),
      call('thenAField', 'src/lib.ts:Store.add'),
      call('thenAField', 'src/types.ts:Holder'),
      call('thenAField', FIRE),
      call('theSecond', 'src/lib.ts:Disposable.second'),
      call('theSecond', 'src/types.ts:Emitter'),
      call('theSecond', FIRE),
      call('optional', 'src/lib.ts:Disposable.optional'),
      call('optional', 'src/types.ts:Emitter'),
      call('optional', FIRE),
      call('beforeARest', 'src/lib.ts:Disposable.beforeARest'),
      call('beforeARest', 'src/types.ts:Emitter'),
      call('beforeARest', FIRE),
      call('aStatic', 'src/lib.ts:Disposable.keep'),
      call('aStatic', 'src/types.ts:Emitter'),
      call('aStatic', FIRE),
      call('aFunction', 'src/lib.ts:keep'),
      call('aFunction', 'src/types.ts:Emitter'),
      call('aFunction', FIRE),
      call('anArrow', 'src/lib.ts:arrow'),
      call('anArrow', 'src/types.ts:Emitter'),
      call('anArrow', FIRE),
      call('aSignature', 'src/lib.ts:Registry.register'),
      call('aSignature', 'src/types.ts:Emitter'),
      call('aSignature', FIRE),
      call('parenthesized', 'src/lib.ts:Store.add'),
      call('parenthesized', 'src/types.ts:Emitter'),
      call('parenthesized', FIRE),
      call('awaited', 'src/lib.ts:keep'),
      call('awaited', 'src/types.ts:Emitter'),
      call('awaited', FIRE),
      call('withArguments', 'src/lib.ts:Store.add'),
      call('withArguments', 'src/types.ts:Typed'),
      call('withArguments', 'src/types.ts:Typed.fire'),
      // The argument of the outer `add` is a call, read as the chain it is (called-argument-edges.test.ts).
      call('nested', 'src/lib.ts:Store.add'),
      call('nested', 'src/lib.ts:keep'),
      call('nested', 'src/types.ts:Emitter'),
      call('nested', FIRE),
    ]);
  });

  it('stores no edge where the argument is not written as a class constructed, or the member is no method of it', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/lib.ts': LIB,
      'src/use.ts': `import { Store } from './lib.js';
import type { Shape } from './types.js';
import * as types from './types.js';
import { Built, Emitter, Inner, Loud, aConstant, notAClass } from './types.js';
declare const shaped: new () => Shape;
export function theClassItself(s: Store): void { s.add(Emitter).fire(); }
export function theClassItselfStatic(s: Store): void { s.add(Emitter).of(); }
export function aValue(s: Store): void { s.add(aConstant).fire(); }
export function aLocal(s: Store): void { const e = new Emitter(); s.add(e).fire(); }
export function throughANamespace(s: Store): void { s.add(new types.Emitter()).fire(); }
export function aTypeArgumentAtTheCall(s: Store): void { s.add<Emitter>(new Emitter()).fire(); }
export function aSpread(s: Store): void { const all = [new Emitter()] as const; s.add(...all).fire(); }
export function inANamespace(s: Store): void { s.add(new Inner.Emitter()).fire(); }
namespace Here { export class Made { fire(): void {} } }
export function inANamespaceOfTheFile(s: Store): void { s.add(new Here.Made()).fire(); }
export function aConstantAndAnInterfaceOfTheName(s: Store): void { s.add(new Built()).fire(); }
export function aFunctionConstructed(s: Store): void { s.add(new notAClass()).fire(); }
export function notAClassConstructed(s: Store): void { s.add(new shaped()).fire(); }
export function aParameterConstructed(s: Store, Loud: typeof Emitter): void { s.add(new Loud()).fire(); }
export function aLocalConstructed(s: Store): void { const Loud = Emitter; s.add(new Loud()).fire(); }
export const itsOwnName = function Emitter(this: unknown, s: Store): void { s.add(new Emitter()).fire(); };
export function anAccessor(s: Store): void { s.add(new Emitter()).event(); }
export function aProperty(s: Store): void { s.add(new Emitter()).listen(); }
export function aStaticOfIt(s: Store): void { s.add(new Emitter()).of(); }
`,
    });

    const ADD = 'src/lib.ts:Store.add';
    const NEW = 'src/types.ts:Emitter';
    await expectCallsFromUse(dir, [
      call('theClassItself', ADD),
      call('theClassItselfStatic', ADD),
      call('aValue', ADD),
      call('aLocal', ADD),
      call('aLocal', NEW),
      call('throughANamespace', ADD),
      call('throughANamespace', NEW),
      call('aTypeArgumentAtTheCall', ADD),
      call('aTypeArgumentAtTheCall', NEW),
      call('aSpread', ADD),
      call('aSpread', NEW),
      call('inANamespace', ADD),
      call('inANamespaceOfTheFile', ADD),
      call('aConstantAndAnInterfaceOfTheName', ADD),
      call('aConstantAndAnInterfaceOfTheName', 'src/types.ts:Built'),
      call('itsOwnName', ADD),
      call('aFunctionConstructed', ADD),
      // `new` of a function is stored to the function, as with no call around it.
      call('aFunctionConstructed', 'src/types.ts:notAClass'),
      call('notAClassConstructed', ADD),
      call('aParameterConstructed', ADD),
      call('aLocalConstructed', ADD),
      // An accessor is found as it is on any receiver of the class.
      call('anAccessor', ADD),
      call('anAccessor', NEW),
      call('anAccessor', 'src/types.ts:Emitter.event'),
      call('aProperty', ADD),
      call('aProperty', NEW),
      call('aStaticOfIt', ADD),
      call('aStaticOfIt', NEW),
    ]);
  });

  it('stores no edge where the function does not return one parameter as it is, or the parameter is read from something else as well', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/lib.ts': LIB,
      'src/use.ts': `import type { Box, Carrier, Disposable } from './lib.js';
import { Emitter, Loud } from './types.js';
export function twoGiven(d: Disposable): void { d.both(new Loud(), new Emitter()).fire(); }
export function aDefault(d: Disposable): void { d.defaulted(new Loud(), new Emitter()).fire(); }
export function inAnotherParameter(d: Disposable): void { d.inAnother(new Loud(), [new Emitter()]).fire(); }
export function aThisParameter(d: Disposable & Carrier<Emitter>): void { d.aThis(new Loud()).fire(); }
export function itsOwnThis(d: Disposable): void { d.fluent(new Loud()).both(new Loud(), new Loud()); }
export function anArrayOfIt(d: Disposable): void { d.many(new Emitter()).fire(); }
export function aPromiseOfIt(d: Disposable): void { d.later(new Emitter()).fire(); }
export function aRest(d: Disposable): void { d.rest(new Emitter()).fire(); }
export function fromAnArray(d: Disposable): void { d.anArray(new Emitter()).fire(); }
export function anotherParameter(d: Disposable): void { d.another(new Emitter()).fire(); }
export function shadowed(d: Disposable): void { d.shadowed(new Emitter()).fire(); }
export function calledTwoWays(d: Disposable): void { d.over(new Emitter()).fire(); }
export function theClassParameter(box: Box<Emitter>): void { box.put(new Loud()).fire(); }
`,
    });

    const NEW = 'src/types.ts:Emitter';
    const LOUD = 'src/types.ts:Loud';
    await expectCallsFromUse(dir, [
      call('twoGiven', 'src/lib.ts:Disposable.both'),
      call('twoGiven', LOUD),
      call('twoGiven', NEW),
      call('aDefault', 'src/lib.ts:Disposable.defaulted'),
      call('aDefault', LOUD),
      call('aDefault', NEW),
      call('inAnotherParameter', 'src/lib.ts:Disposable.inAnother'),
      call('inAnotherParameter', LOUD),
      call('inAnotherParameter', NEW),
      call('aThisParameter', 'src/lib.ts:Disposable.aThis'),
      call('itsOwnThis', 'src/lib.ts:Disposable.fluent'),
      call('itsOwnThis', LOUD),
      call('aThisParameter', LOUD),
      call('anArrayOfIt', 'src/lib.ts:Disposable.many'),
      call('anArrayOfIt', NEW),
      call('aPromiseOfIt', 'src/lib.ts:Disposable.later'),
      call('aPromiseOfIt', NEW),
      call('aRest', 'src/lib.ts:Disposable.rest'),
      call('aRest', NEW),
      call('fromAnArray', 'src/lib.ts:Disposable.anArray'),
      call('fromAnArray', NEW),
      call('anotherParameter', 'src/lib.ts:Disposable.another'),
      call('anotherParameter', NEW),
      call('shadowed', 'src/lib.ts:Disposable.shadowed'),
      call('shadowed', NEW),
      call('calledTwoWays', 'src/lib.ts:Disposable.over'),
      call('calledTwoWays', NEW),
      call('theClassParameter', 'src/lib.ts:Box.put'),
      call('theClassParameter', LOUD),
    ]);
  });

  it('reads a field of the class that says no type and is set from a call on `this` as that call, and no other field so', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/lib.ts': LIB + `export class Container { get<T>(type: new () => T): T { return new type(); } }\n`,
      'src/use.ts': `import { Container, Disposable, keep } from './lib.js';
import type { Shape } from './types.js';
import { Emitter, Loud } from './types.js';
export class Widget extends Disposable {
  private readonly container = new Container();
  private readonly _set = this._register(new Emitter());
  readonly shown = this._register(new Emitter());
  readonly #hidden = this._register(new Loud());
  private readonly _got = this.container.get(Loud);
  private readonly _parenthesized = (this._register(new Emitter()))!;
  private readonly _annotated: Shape = this._register(new Emitter());
  private readonly _annotatedWithNoName: { fire(): void } = this._register(new Emitter());
  private readonly _notOnThis = keep(new Emitter());
  private readonly _notACall = this._set;
  static readonly shared = Widget.keep(new Emitter());
  static readonly ofTheClass = this.keep(new Emitter());
  private readonly ofTheClass = this._register(new Loud());
  set(): void { this._set.fire(); }
  hidden(): void { this.#hidden.fire(); }
  got(): void { this._got.fire(); }
  parenthesized(): void { this._parenthesized.fire(); }
  inAnArrow(): void { [1].forEach(() => this._set.fire()); }
  annotated(): void { this._annotated.fire(); }
  annotatedWithNoName(): void { this._annotatedWithNoName.fire(); }
  notOnThis(): void { this._notOnThis.fire(); }
  notACall(): void { this._notACall.fire(); }
  ofItsOwnSide(): void { this.ofTheClass.fire(); }
  static ofTheStaticSide(): void { this.ofTheClass.fire(); }
  theSameThis(this: Widget): void { this._set.fire(); }
  aThisParameter(this: Other): void { this._set.fire(); }
  anotherThis(): void { [1].forEach(function (this: Other) { this._set.fire(); }); }
  aParameterOfTheName(Emitter: number): void { void Emitter; this._set.fire(); }
}
export class Other { _set = { fire(): void {} }; _register<T>(o: T): T { return o; } }
export class Below extends Widget {
  inherited(): void { this.shown.fire(); }
}
`,
      'src/script.js': `import { Disposable } from './lib.js';
import { Emitter } from './types.js';
export class Script extends Disposable {
  _set = this._register(new Emitter());
  set() { this._set.fire(); }
}
`,
    });
    await indexFull(dir);
    const dump = await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
    const calls = dump.edges.filter((line) => /^POTENTIAL_CALL src\/(use\.ts|script\.js):[A-Za-z]+\.[A-Za-z]+ -> /.test(line));

    expect(calls).toEqual(
      [
        call('Widget.set', FIRE),
        call('Widget.hidden', 'src/types.ts:Loud.fire'),
        call('Widget.got', 'src/types.ts:Loud.fire'),
        call('Widget.parenthesized', FIRE),
        call('Widget.inAnArrow', FIRE),
        call('Widget.annotated', 'src/types.ts:Shape.fire'),
        call('Widget.ofItsOwnSide', 'src/types.ts:Loud.fire'),
        call('Widget.ofTheStaticSide', FIRE),
        call('Widget.theSameThis', FIRE),
      ].sort(),
    );
  });

  it('keeps a class given and a class constructed apart: neither is read by the rule of the other', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/lib.ts': `export class Mixed {
  get<T>(type: new () => T): T { return new type(); }
  keep<T>(o: T): T { return o; }
}
`,
      'src/use.ts': `import type { Mixed } from './lib.js';
import { Emitter } from './types.js';
export function constructedWhereAClassIsTaken(m: Mixed): void { m.get(new Emitter() as never).fire(); m.get(new Emitter()).fire(); }
export function aClassWhereAValueIsKept(m: Mixed): void { m.keep(Emitter).fire(); m.keep(Emitter).of(); }
export function theSameCallWithTheClassConstructed(m: Mixed): void { m.keep(new Emitter()).fire(); }
export function theSameCallWithTheClassGiven(m: Mixed): void { m.keep(Emitter).fire(); }
`,
    });

    await expectCallsFromUse(dir, [
      call('constructedWhereAClassIsTaken', 'src/lib.ts:Mixed.get'),
      call('constructedWhereAClassIsTaken', 'src/types.ts:Emitter'),
      call('aClassWhereAValueIsKept', 'src/lib.ts:Mixed.keep'),
      call('theSameCallWithTheClassConstructed', 'src/lib.ts:Mixed.keep'),
      call('theSameCallWithTheClassConstructed', 'src/types.ts:Emitter'),
      call('theSameCallWithTheClassConstructed', FIRE),
      call('theSameCallWithTheClassGiven', 'src/lib.ts:Mixed.keep'),
    ]);
  });

  it('does not read a constant constructed as the constant, where the call returns what a value carries', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Impl { run(): void {} }\nexport class Second { run(): void {} }\n`,
      // What constructing a \`Ref\` gives carries another type than the \`Ref\` does.
      'src/lib.ts': `import type { Second } from './types.js';
export interface Ref<T> { new (): Ref<Second>; type: T }
export function make<T>(id: string): Ref<T> { return id as never; }
export interface Accessor { get<T>(ref: Ref<T>): T }
`,
      'src/use.ts': `import type { Accessor } from './lib.js';
import { make } from './lib.js';
import type { Impl } from './types.js';
const implRef = make<Impl>('impl');
export function theConstant(a: Accessor): void { a.get(implRef).run(); }
export function theConstantConstructed(a: Accessor): void { a.get(new implRef()).run(); }
`,
    });

    await expectCallsFromUse(dir, [
      call(FILE_TOP_LEVEL, 'src/lib.ts:make'),
      call('theConstant', 'src/lib.ts:Accessor.get'),
      call('theConstant', 'src/types.ts:Impl.run'),
      call('theConstantConstructed', 'src/lib.ts:Accessor.get'),
    ]);
  });

  it('places the call again when the class constructed, the function, or the name comes to be another', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/given.ts': `import { Emitter } from './types.js';\nexport class Given extends Emitter {}\n`,
      'src/lib.ts': `export class Store { add<T>(o: T): T { return o; } }\n`,
      'src/use.ts': `import type { Store } from './lib.js';\nimport { Given } from './given.js';\nexport function chained(s: Store): void { s.add(new Given()).fire(); }\nexport function aConstant(s: Store): void { const g = s.add(new Given()); g.fire(); }\n`,
    });
    await indexFull(dir);
    const ADD = 'src/lib.ts:Store.add';
    const to = (target: string): string[] => [
      call('aConstant', ADD),
      call('aConstant', 'src/given.ts:Given'),
      ...(target === '' ? [] : [call('aConstant', target)]),
      call('chained', ADD),
      call('chained', 'src/given.ts:Given'),
      ...(target === '' ? [] : [call('chained', target)]),
    ];
    const step = async (path: string, content: string, target: string): Promise<void> => {
      editFile(dir, path, content);
      await indexIncremental(dir);
      await expectGraphEqualsFullIndex(dir);
      expect(await callsFromUse(dir)).toEqual(to(target).sort());
    };
    expect(await callsFromUse(dir)).toEqual(to(FIRE).sort());

    // The class constructed comes to declare the method itself.
    await step('src/given.ts', `import { Emitter } from './types.js';\nexport class Given extends Emitter { override fire(): void {} }\n`, 'src/given.ts:Given.fire');
    // It comes to be a function of the same name, and a class again.
    await step('src/given.ts', `export function Given(): void {}\n`, '');
    await step('src/given.ts', `export class Given { fire(): void {} }\n`, 'src/given.ts:Given.fire');
    await step('src/given.ts', `import { Emitter } from './types.js';\nexport class Given extends Emitter {}\n`, FIRE);
    // The function comes to take the value in another position, to take a class, to return something else, and to be as it was.
    await step('src/lib.ts', `export class Store { add<T>(name: T | string, o?: T): T { return (o ?? name) as T; } }\n`, '');
    await step('src/lib.ts', `export class Store { add<T>(o: new () => T): T { return new o(); } }\n`, '');
    await step('src/lib.ts', `export class Store { add<T>(o: T): T[] { return [o]; } }\n`, '');
    await step('src/lib.ts', `export class Store { add<T>(o: T): T { return o; } }\n`, FIRE);
    // The method above the class constructed changes where the class does not.
    await step('src/types.ts', TYPES.replace('export class Emitter {', 'export class Base { fire(): void {} }\nexport class Emitter extends Base {').replace('fire(): void {} static of', 'static of'), 'src/types.ts:Base.fire');
    // Every step indexes the project twice, once to compare with: the limit is one chosen for that (D200).
  }, 30_000);
});
