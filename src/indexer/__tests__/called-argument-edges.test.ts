import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configFor, dumpGraph, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on what a call returns, where the call returns the value it
// is given and that value is itself a call
// (`this._register(this.inst.createInstance(Tool)).run()`): the argument is
// read as the chain it is. Checker-widening, stage 9, R3.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} static klass(): new () => Other { return Other; } }
export class Other { run(): void {} }
export class Wrong { run(): void {} }
export class Holder { tool!: Tool; }
export class Extra { extra(): void {} }
`;
const MAKER = `import { Extra, Holder, Other, Tool, Wrong } from './types.js';
export class Maker {
  makers!: Maker;
  make(): Tool { return new Tool(); }
  holder(): Holder { return new Holder(); }
  untyped() { return new Tool(); }
  either(): Tool | Other { return new Tool(); }
  later(): Promise<Tool> { return Promise.resolve(new Tool()); }
  self(): this { return this; }
  static shared(): Tool { return new Tool(); }
  shared(): Wrong { return new Wrong(); }
  other(): Other { return new Other(); }
  both(): Tool & Extra { return new Tool() as Tool & Extra; }
}
export class Decoy { make(): Wrong { return new Wrong(); } }
export function makeTool(): Tool { return new Tool(); }
export function makeAnother(): Tool { return new Tool(); }
export function makeLater(): Tool { return new Tool(); }
export class Local { make(): Wrong { return new Wrong(); } }
export const maker = new Maker();
`;
const LIB = `import type { Other, Tool } from './types.js';
export class Store {
  add<T extends object>(o: T): T { return o; }
  second<T>(name: string, o: T): T { void name; return o; }
}
export interface ServiceIdentifier<T> { type: T; again(): ServiceIdentifier<Other> }
export function createDecorator<T>(id: string): ServiceIdentifier<T> { return id as never; }
export interface Accessor { get<T>(id: ServiceIdentifier<T>): T }
export const ITool = createDecorator<Tool>('tool');
export interface Inst {
  createInstance<C extends new (...args: any[]) => unknown, R extends InstanceType<C>>(ctor: C, ...rest: ConstructorParameters<C>): R;
}
export class Base {
  protected inst!: Inst;
  protected _register<T extends object>(o: T): T { return o; }
}
`;
const USE = `import { Base, ITool, Store } from './lib.js';
import type { Accessor, Inst } from './lib.js';
import { Decoy, Local as Elsewhere, Maker, makeTool, makeAnother as renamedMake, maker } from './maker.js';
import { Tool, Tool as Renamed, Wrong } from './types.js';
class Local { make(): Tool { return new Tool(); } }
export class Widget extends Base {
  private readonly own = new Maker();
  private readonly _tool = this._register(this.inst.createInstance(Tool));
  private readonly _made = this._register(this.own.make());
  aField(): void { this._tool.run(); }
  aFieldOfADeclaredReturn(): void { this._made.run(); }
  chained(): void { this._register(this.inst.createInstance(Tool)).run(); }
  aConstant(): void { const t = this._register(this.inst.createInstance(Tool)); t.run(); }
  private readonly inAFunctionOfAField = (s: Store, m: Maker): void => { s.add(m.make()).run(); };
  aFunctionOfItsOwnThis(s: Store): () => void { return function (this: Widget) { s.add(this.own.make()).run(); }; }
}
export class Sided {
  static shared(): Tool { return new Tool(); }
  shared(): Wrong { return new Wrong(); }
  static onTheStaticSide(s: Store): void { s.add(this.shared()).run(); }
  onTheInstanceSide(s: Store): void { s.add(this.shared()).run(); }
}
export class Scoped extends Base {
  private readonly _t = this._register(maker.make());
  aFieldReadInAnotherScope(maker: Decoy): void { void maker; this._t.run(); }
}
export function aParameter(s: Store, m: Maker): void { s.add(m.make()).run(); }
export function theClassGiven(s: Store, inst: Inst): void { s.add(inst.createInstance(Tool)).run(); }
export function twice(s: Store, m: Maker): void { s.add(s.add(m.make())).run(); }
export function aFunction(s: Store): void { s.add(makeTool()).run(); }
export function aRenamedFunction(s: Store): void { s.add(renamedMake()).run(); }
export function constructedFirst(s: Store): void { s.add(new Maker().make()).run(); }
export function aStatic(s: Store): void { s.add(Maker.shared()).run(); }
export function anInstanceOfTheSameName(s: Store, m: Maker): void { s.add(m.shared()).run(); }
export function anIntersection(s: Store, m: Maker): void { s.add(m.both()).extra(); }
export async function importedWhereItIsCalled(s: Store): Promise<void> { const { makeLater } = await import('./maker.js'); s.add(makeLater()).run(); }
export function ofTheFileUnderAnImportedName(s: Store): void { void Elsewhere; s.add(new Local().make()).run(); }
export function anotherMember(s: Store, m: Maker): void { s.add(m.other()).run(); }
export function aRenamedClassGiven(s: Store, inst: Inst): void { s.add(inst.createInstance(Renamed)).run(); }
export function aConstantGiven(accessor: Accessor): void { accessor.get(ITool).run(); }
export function anImportedConstant(s: Store): void { s.add(maker.make()).run(); }
export function theSecond(s: Store, m: Maker): void { s.second('a', m.make()).run(); }
export function thenAField(s: Store, m: Maker): void { s.add(m.holder()).tool.run(); }
export function throughAField(s: Store, m: Maker): void { s.add(m.makers.make()).run(); }
export function returningItself(s: Store, m: Maker): void { s.add(m.self()).make().run(); }
export function aConstantSetFromOne(s: Store, m: Maker): void { const t = s.add(m.make()); t.run(); }

export function untyped(s: Store, m: Maker): void { s.add(m.untyped()).run(); }
export function aUnion(s: Store, m: Maker): void { s.add(m.either()).run(); }
export function aPromise(s: Store, m: Maker): void { s.add(m.later()).run(); }
export async function awaitedArgument(s: Store, m: Maker): Promise<void> { s.add(await m.later()).run(); }
export function computed(s: Store, m: Maker): void { s.add(m['make']()).run(); }
export function typeArgumentsWritten(s: Store, m: Maker): void { s.add<Tool>(m.make()).run(); }
export function innerTypeArgumentsWritten(s: Store, inst: Inst): void { s.add(inst.createInstance<typeof Tool, Other>(Tool)).run(); }
export function aCallWhereAClassIsRead(inst: Inst): void { inst.createInstance(Tool.klass()).run(); }
export function aCallWhereAConstantIsRead(accessor: Accessor): void { accessor.get(ITool.again()).run(); }
export function aParameterOfAnotherFunction(s: Store, m: Maker): void { const t = s.add(m.make()); [new Decoy()].forEach((m: Decoy) => { void m; t.run(); }); }
export function aCallInACallReadWhereAParameterHasTheName(s: Store, x: Decoy): void { const t = s.add(s.add(x.make())); function g(x: Maker): void { void x; t.run(); } void g; }
export function aConstantOfOneReadWhereAParameterHasTheName(s: Store, x: Decoy): void { const q = x; const t = s.add(q.make()); function g(x: Maker): void { void x; t.run(); } void g; }
export function anImportUnderAParameterOfTheName(s: Store): void { const t = s.add(s.add(maker.make())); const g = (maker: Decoy): void => { void maker; t.run(); }; void g; }
export function fourConstantsSetFromCalls(s: Store, m: Maker): void { const c1 = s.add(m.self()); const c2 = s.add(c1.self()); const c3 = s.add(c2.self()); const c4 = s.add(c3.self()); c4.make().run(); }
// Not read: one constant more than are followed, as for constants set one from another.
export function fiveConstantsSetFromCalls(s: Store, m: Maker): void { const c1 = s.add(m.self()); const c2 = s.add(c1.self()); const c3 = s.add(c2.self()); const c4 = s.add(c3.self()); const c5 = s.add(c4.self()); c5.make().run(); }
// Not read: the constant is read where the call around it is, and that is on an awaited value (D185).
export async function aConstantInAnAwaited(s: Store, m: Maker): Promise<void> { const q = m.self(); (await s.add(q.make())).run(); }
export function setFromItself(s: Store): void { const a = s.add(a.make()); a.run(); }
`;
const call = (from: string, to: string): string => `POTENTIAL_CALL src/use.ts:${from} -> src/types.ts:${to}`;

/** The calls of a `run` or an `extra` stored from `src/use.ts`, as the graph stands. */
async function runsFromUse(dir: string): Promise<readonly string[]> {
  const dump = await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
  return dump.edges.filter((line) => line.startsWith('POTENTIAL_CALL src/use.ts:') && /\.(run|extra)$/.test(line));
}

describe('a call on what a call returns, given a call', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('called-argument-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the argument as the chain it is, and stores no edge where it is not one', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/maker.ts': MAKER, 'src/lib.ts': LIB, 'src/use.ts': USE });

    await indexFull(dir);

    expect(await runsFromUse(dir)).toEqual(
      [
        call('Widget.aField', 'Tool.run'),
        call('Widget.aFieldOfADeclaredReturn', 'Tool.run'),
        call('Widget.chained', 'Tool.run'),
        call('Widget.aConstant', 'Tool.run'),
        call('Sided.onTheStaticSide', 'Tool.run'),
        call('Sided.onTheInstanceSide', 'Wrong.run'),
        call('aParameter', 'Tool.run'),
        call('theClassGiven', 'Tool.run'),
        call('twice', 'Tool.run'),
        call('aFunction', 'Tool.run'),
        call('aRenamedFunction', 'Tool.run'),
        call('constructedFirst', 'Tool.run'),
        call('aStatic', 'Tool.run'),
        call('anInstanceOfTheSameName', 'Wrong.run'),
        call('anotherMember', 'Other.run'),
        call('anIntersection', 'Extra.extra'),
        call('fourConstantsSetFromCalls', 'Tool.run'),
        call('importedWhereItIsCalled', 'Tool.run'),
        call('ofTheFileUnderAnImportedName', 'Tool.run'),
        // A function set to a field is the class's own code.
        call('Widget', 'Tool.run'),
        call('aRenamedClassGiven', 'Tool.run'),
        call('aConstantGiven', 'Tool.run'),
        call('anImportedConstant', 'Tool.run'),
        call('theSecond', 'Tool.run'),
        call('thenAField', 'Tool.run'),
        call('throughAField', 'Tool.run'),
        call('returningItself', 'Tool.run'),
        call('aConstantSetFromOne', 'Tool.run'),
      ].sort(),
    );
  }, 30_000);

  it('places the call again when what the argument returns changes in another file', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/maker.ts': MAKER, 'src/lib.ts': LIB, 'src/use.ts': USE });
    await indexFull(dir);
    const ofAParameter = async (): Promise<readonly string[]> => (await runsFromUse(dir)).filter((line) => line.includes(':aParameter '));
    const changed = MAKER.replace('make(): Tool { return new Tool(); }', 'make(): Other { return new Other(); }');
    expect(changed).not.toBe(MAKER);

    editFile(dir, 'src/maker.ts', changed);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    expect(await ofAParameter()).toEqual([call('aParameter', 'Other.run')]);
  }, 30_000);

  it('reads each call given once, however many constants set from a call lead to it', async () => {
    const given = (name: string): string => Array.from({ length: 24 }, () => `${name}.self()`).join(', ');
    const constants = [1, 2, 3].map((i) => `  const c${String(i)} = s.many(${given(`c${String(i - 1)}`)});`).join('\n');
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/maker.ts': MAKER,
      'src/wide.ts': `import { Maker } from './maker.js';
export class Wide { many<T>(o: T, ...rest: unknown[]): T { void rest; return o; } }
export function wide(s: Wide, m: Maker): void {
  const c0 = s.many(m.self());
${constants}
  c3.make().run();
}
`,
    });

    await indexFull(dir);

    const dump = await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
    expect(dump.edges.filter((line) => line.endsWith('.run'))).toEqual(['POTENTIAL_CALL src/wide.ts:wide -> src/types.ts:Tool.run']);
  }, 5_000);
});
