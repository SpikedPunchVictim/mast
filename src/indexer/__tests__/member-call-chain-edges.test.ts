import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  editFile,
  expectEdges,
  expectGraphEqualsFullIndex,
  expectMemberTypes,
  expectStoredEdges,
  indexIncremental,
  makeProject,
  writeFiles,
} from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on what another call returns (`a.b().m()`, `(await
// a.b()).m()`): the declared return type of a method is stored beside the
// declared type of a field, and the chain walk reads it at a step that is a
// call (checker-widening, stage 2 of the member types).
// ---------------------------------------------------------------------------

const TOOL = `export class Tool { run(): void {} }
export class Other { run(): void {} }
`;
const MAKER = `import { Tool, Other } from './tool.js';
export class Holder { tool!: Tool; maker!: Maker; }
export class Maker {
  ready!: Promise<Tool>;
  field!: Tool;
  fn!: () => Tool;
  make(): Tool { return new Tool(); }
  later(): Promise<Tool> { return Promise.resolve(new Tool()); }
  laterOf<T>(_: T): Promise<Tool> { return Promise.resolve(new Tool()); }
  static create(): Maker { return new Maker(); }
  self(): this { return this; }
  laterSelf(): Promise<this> { return Promise.resolve(this); }
  maybe(): Tool | undefined { return undefined; }
  holder(): Holder { return new Holder(); }
  over(a: string): Tool;
  over(a: number): Tool;
  over(_: unknown): Tool | Other { return new Tool(); }
  mixed(a: string): Tool;
  mixed(a: number): Other;
  mixed(_: unknown): Tool | Other { return new Tool(); }
  inferred() { return new Tool(); }
  guard(x: unknown): x is Tool { return x instanceof Tool; }
  either(): Tool | Other { return new Tool(); }
  list(): Tool[] { return []; }
  generic<T extends Tool>(t: T): T { return t; }
  get got(): Tool { return new Tool(); }
}
export class Sub extends Maker { own(): Tool { return new Tool(); } }
export interface Shape { make(): Tool; later(): Promise<Tool>; two(a: string): Tool; two(a: number): Other; }
export abstract class Abs { abstract make(): Tool; }
`;
/** The calls `MAKER` itself makes. */
const MAKER_CALLS = [
  'POTENTIAL_CALL src/maker.ts:Maker.create -> src/maker.ts:Maker',
  'POTENTIAL_CALL src/maker.ts:Maker.either -> src/tool.ts:Tool',
  'POTENTIAL_CALL src/maker.ts:Maker.got -> src/tool.ts:Tool',
  'POTENTIAL_CALL src/maker.ts:Maker.holder -> src/maker.ts:Holder',
  'POTENTIAL_CALL src/maker.ts:Maker.inferred -> src/tool.ts:Tool',
  'POTENTIAL_CALL src/maker.ts:Maker.later -> src/tool.ts:Tool',
  'POTENTIAL_CALL src/maker.ts:Maker.laterOf -> src/tool.ts:Tool',
  'POTENTIAL_CALL src/maker.ts:Maker.make -> src/tool.ts:Tool',
  'POTENTIAL_CALL src/maker.ts:Maker.mixed -> src/tool.ts:Tool',
  'POTENTIAL_CALL src/maker.ts:Maker.over -> src/tool.ts:Tool',
  'POTENTIAL_CALL src/maker.ts:Sub.own -> src/tool.ts:Tool',
];

describe('a call on what a call returns', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('member-call-chain-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores what calling each method returns, for the forms that name one type', async () => {
    writeFiles(dir, { 'src/tool.ts': TOOL, 'src/maker.ts': MAKER });

    await expectMemberTypes(dir, [
      // What the call is given, which only the caller says (stage 6).
      'src/maker.ts:Maker.generic() is argument 0 itself',
      'src/maker.ts:Abs.make() is src/tool.ts:Tool',
      'src/maker.ts:Holder.maker is src/maker.ts:Maker',
      'src/maker.ts:Holder.tool is src/tool.ts:Tool',
      'src/maker.ts:Maker.field is src/tool.ts:Tool',
      'src/maker.ts:Maker.got is src/tool.ts:Tool',
      'src/maker.ts:Maker.holder() is src/maker.ts:Holder',
      'src/maker.ts:Maker.later() is a promise of src/tool.ts:Tool',
      'src/maker.ts:Maker.laterOf() is a promise of src/tool.ts:Tool',
      'src/maker.ts:Maker.laterSelf() is a promise of itself',
      'src/maker.ts:Maker.make() is src/tool.ts:Tool',
      'src/maker.ts:Maker.maybe() is src/tool.ts:Tool',
      'src/maker.ts:Maker.over() is src/tool.ts:Tool',
      'src/maker.ts:Maker.ready is a promise of src/tool.ts:Tool',
      'src/maker.ts:Maker.self() is itself',
      'src/maker.ts:Shape.later() is a promise of src/tool.ts:Tool',
      'src/maker.ts:Shape.make() is src/tool.ts:Tool',
      'src/maker.ts:Sub.own() is src/tool.ts:Tool',
      'static src/maker.ts:Maker.create() is src/maker.ts:Maker',
    ]);
  });

  it('follows a call in the chain by the return type the method declares', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/maker.ts': MAKER,
      'src/use.ts': `import { Maker, type Abs, type Holder, type Shape, type Sub } from './maker.js';
export function onParam(m: Maker): void { m.make().run(); }
export function onInterface(s: Shape): void { s.make().run(); }
export function onAbstract(a: Abs): void { a.make().run(); }
export function onStatic(): void { Maker.create().make().run(); }
export function onNew(): void { new Maker().make().run(); }
export function fieldAfter(m: Maker): void { m.holder().tool.run(); }
export function fieldBefore(h: Holder): void { h.maker.make().run(); }
export function inherited(s: Sub): void { s.make().run(); }
export function optional(m: Maker): void { m.maybe()?.run(); m.maybe()!.run(); }
export function overloads(m: Maker): void { m.over('a').run(); }
export class User extends Maker { go(): void { this.make().run(); } }
`,
    });

    const run = 'src/tool.ts:Tool.run';
    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/use.ts:User.go -> src/maker.ts:Maker.make',
        `POTENTIAL_CALL src/use.ts:User.go -> ${run}`,
        'POTENTIAL_CALL src/use.ts:fieldAfter -> src/maker.ts:Maker.holder',
        `POTENTIAL_CALL src/use.ts:fieldAfter -> ${run}`,
        'POTENTIAL_CALL src/use.ts:fieldBefore -> src/maker.ts:Maker.make',
        `POTENTIAL_CALL src/use.ts:fieldBefore -> ${run}`,
        'POTENTIAL_CALL src/use.ts:inherited -> src/maker.ts:Maker.make',
        `POTENTIAL_CALL src/use.ts:inherited -> ${run}`,
        'POTENTIAL_CALL src/use.ts:onAbstract -> src/maker.ts:Abs.make',
        `POTENTIAL_CALL src/use.ts:onAbstract -> ${run}`,
        'POTENTIAL_CALL src/use.ts:onInterface -> src/maker.ts:Shape.make',
        `POTENTIAL_CALL src/use.ts:onInterface -> ${run}`,
        'POTENTIAL_CALL src/use.ts:onNew -> src/maker.ts:Maker',
        'POTENTIAL_CALL src/use.ts:onNew -> src/maker.ts:Maker.make',
        `POTENTIAL_CALL src/use.ts:onNew -> ${run}`,
        'POTENTIAL_CALL src/use.ts:onParam -> src/maker.ts:Maker.make',
        `POTENTIAL_CALL src/use.ts:onParam -> ${run}`,
        'POTENTIAL_CALL src/use.ts:onStatic -> src/maker.ts:Maker.create',
        'POTENTIAL_CALL src/use.ts:onStatic -> src/maker.ts:Maker.make',
        `POTENTIAL_CALL src/use.ts:onStatic -> ${run}`,
        'POTENTIAL_CALL src/use.ts:optional -> src/maker.ts:Maker.maybe',
        `POTENTIAL_CALL src/use.ts:optional -> ${run}`,
        'POTENTIAL_CALL src/use.ts:overloads -> src/maker.ts:Maker.over',
        `POTENTIAL_CALL src/use.ts:overloads -> ${run}`,
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads through a promise only where the value is awaited', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/maker.ts': MAKER,
      'src/use.ts': `import type { Maker, Shape } from './maker.js';
export async function awaited(m: Maker): Promise<void> { (await m.later()).run(); }
export async function awaitedWithTypeArguments(m: Maker): Promise<void> { (await m.laterOf<string>('a')).run(); }
export async function awaitedOnInterface(s: Shape): Promise<void> { (await s.later()).run(); }
export async function awaitedField(m: Maker): Promise<void> { (await m.ready).run(); }
export async function awaitedForNothing(m: Maker): Promise<void> { (await m.make()).run(); }
export function notAwaited(m: Maker): void { m.later().run(); }
export function fieldNotAwaited(m: Maker): void { m.ready.run(); }
export async function wholeAwaited(m: Maker): Promise<void> { await m.later().run(); }
`,
    });

    const run = 'src/tool.ts:Tool.run';
    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/use.ts:awaited -> src/maker.ts:Maker.later',
        `POTENTIAL_CALL src/use.ts:awaited -> ${run}`,
        `POTENTIAL_CALL src/use.ts:awaitedField -> ${run}`,
        'POTENTIAL_CALL src/use.ts:awaitedForNothing -> src/maker.ts:Maker.make',
        `POTENTIAL_CALL src/use.ts:awaitedForNothing -> ${run}`,
        'POTENTIAL_CALL src/use.ts:awaitedOnInterface -> src/maker.ts:Shape.later',
        `POTENTIAL_CALL src/use.ts:awaitedOnInterface -> ${run}`,
        'POTENTIAL_CALL src/use.ts:awaitedWithTypeArguments -> src/maker.ts:Maker.laterOf',
        `POTENTIAL_CALL src/use.ts:awaitedWithTypeArguments -> ${run}`,
        'POTENTIAL_CALL src/use.ts:notAwaited -> src/maker.ts:Maker.later',
        'POTENTIAL_CALL src/use.ts:wholeAwaited -> src/maker.ts:Maker.later',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads a method that returns `this` as the type it was called on', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/maker.ts': MAKER,
      'src/use.ts': `import type { Maker, Sub } from './maker.js';
export function onTheClass(m: Maker): void { m.self().make().run(); }
export function onTheSubclass(s: Sub): void { s.self().own().run(); }
export async function awaited(s: Sub): Promise<void> { (await s.laterSelf()).own(); }
`,
    });

    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/use.ts:awaited -> src/maker.ts:Maker.laterSelf',
        'POTENTIAL_CALL src/use.ts:awaited -> src/maker.ts:Sub.own',
        'POTENTIAL_CALL src/use.ts:onTheClass -> src/maker.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:onTheClass -> src/maker.ts:Maker.self',
        'POTENTIAL_CALL src/use.ts:onTheClass -> src/tool.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:onTheSubclass -> src/maker.ts:Maker.self',
        'POTENTIAL_CALL src/use.ts:onTheSubclass -> src/maker.ts:Sub.own',
        'POTENTIAL_CALL src/use.ts:onTheSubclass -> src/tool.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the call on the way does not say one type', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/maker.ts': MAKER,
      'src/use.ts': `import type { Maker, Shape } from './maker.js';
import type { Tool } from './tool.js';
export function overloadsThatDiffer(m: Maker, s: Shape): void { m.mixed('a').run(); s.two('a').run(); }
export function noAnnotation(m: Maker): void { m.inferred().run(); }
export function union(m: Maker): void { m.either().run(); }
export function array(m: Maker): void { m.list().run(); }
export function typeParameter(m: Maker, t: Tool): void { m.generic(t).run(); }
export function aFieldCalled(m: Maker): void { m.field().run(); m.fn().run(); }
export function aGetterCalled(m: Maker): void { m.got().run(); }
export function aMethodRead(m: Maker): void { m.make.run(); }
export function calledTwice(m: Maker): void { m.make()().run(); }
export function noSuchMethod(m: Maker): void { m.absent().run(); }
`,
    });

    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        // The calls on the way have their own edges, as they had before.
        'POTENTIAL_CALL src/use.ts:aGetterCalled -> src/maker.ts:Maker.got',
        'POTENTIAL_CALL src/use.ts:array -> src/maker.ts:Maker.list',
        'POTENTIAL_CALL src/use.ts:calledTwice -> src/maker.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:noAnnotation -> src/maker.ts:Maker.inferred',
        'POTENTIAL_CALL src/use.ts:overloadsThatDiffer -> src/maker.ts:Maker.mixed',
        'POTENTIAL_CALL src/use.ts:overloadsThatDiffer -> src/maker.ts:Shape.two',
        'POTENTIAL_CALL src/use.ts:typeParameter -> src/maker.ts:Maker.generic',
        'POTENTIAL_CALL src/use.ts:union -> src/maker.ts:Maker.either',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('keeps a called step apart from a read one, a static method from an instance one, and the library\'s `Promise` from another', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/promise.ts': `export class Promise<T> { constructor(readonly value: T) {} }\n`,
      'src/odd.ts': `import { Promise } from './promise.js';
import { Tool, Other } from './tool.js';
export class Odd {
  make(): Tool { return new Tool(); }
  wrapped(): Promise<Tool> { return new Promise(new Tool()); }
  st(): Tool { return new Tool(); }
  static st(a: string): Tool;
  static st(a: number): Other;
  static st(_: unknown): Tool | Other { return new Tool(); }
}
`,
      'src/now.ts': `import { Tool } from './tool.js';
export class Now {
  now(a: string): Tool;
  now(a: number): Promise<Tool>;
  now(_: unknown): Tool | Promise<Tool> { return new Tool(); }
}
`,
      'src/use.ts': `import type { Now } from './now.js';
import type { Odd } from './odd.js';
export function called(o: Odd): void { o.make().run(); }
export function read(o: Odd): void { o.make.run(); }
export async function notThePromise(o: Odd): Promise<void> { (await o.wrapped()).run(); }
export function instanceSide(o: Odd): void { o.st().run(); }
export function overloadsOneOfThemAPromise(n: Now): void { n.now('a').run(); }
export async function parenthesised(o: Odd): Promise<void> { (await (o.make())).run(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/now.ts:Now.now -> src/tool.ts:Tool',
        'POTENTIAL_CALL src/odd.ts:Odd.make -> src/tool.ts:Tool',
        'POTENTIAL_CALL src/odd.ts:Odd.st -> src/tool.ts:Tool',
        'POTENTIAL_CALL src/odd.ts:Odd.wrapped -> src/promise.ts:Promise.constructor',
        'POTENTIAL_CALL src/odd.ts:Odd.wrapped -> src/tool.ts:Tool',
        'POTENTIAL_CALL src/use.ts:called -> src/odd.ts:Odd.make',
        'POTENTIAL_CALL src/use.ts:called -> src/tool.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:instanceSide -> src/odd.ts:Odd.st',
        'POTENTIAL_CALL src/use.ts:instanceSide -> src/tool.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:notThePromise -> src/odd.ts:Odd.wrapped',
        'POTENTIAL_CALL src/use.ts:overloadsOneOfThemAPromise -> src/now.ts:Now.now',
        'POTENTIAL_CALL src/use.ts:parenthesised -> src/odd.ts:Odd.make',
        'POTENTIAL_CALL src/use.ts:parenthesised -> src/tool.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads the `await` before a call with type arguments as on the whole expression (D103)', async () => {
    writeFiles(dir, {
      'src/repo.ts': `export class Row { catch(): void {} }
export class Thenable { then(_: (r: Row) => void): void {} catch(): void {} }
export class Repo {
  find<T>(_?: T): Promise<Row> { return Promise.resolve(new Row()); }
  self<T>(_?: T): Repo { return this; }
  thenable(): Thenable { return new Thenable(); }
}
`,
      'src/use.ts': `import type { Repo } from './repo.js';
export async function wholeAwaited(r: Repo): Promise<void> { await r.find<string>().catch(); }
export async function stepAwaited(r: Repo): Promise<void> { (await r.find<string>()).catch(); }
export async function laterStepAwaited(r: Repo): Promise<void> { (await r.self<string>().thenable()).catch(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/repo.ts:Repo.find -> src/repo.ts:Row',
        'POTENTIAL_CALL src/repo.ts:Repo.thenable -> src/repo.ts:Thenable',
        'POTENTIAL_CALL src/use.ts:laterStepAwaited -> src/repo.ts:Repo.self',
        'POTENTIAL_CALL src/use.ts:laterStepAwaited -> src/repo.ts:Repo.thenable',
        'POTENTIAL_CALL src/use.ts:stepAwaited -> src/repo.ts:Repo.find',
        'POTENTIAL_CALL src/use.ts:stepAwaited -> src/repo.ts:Row.catch',
        'POTENTIAL_CALL src/use.ts:wholeAwaited -> src/repo.ts:Repo.find',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no return type for a method that another body or another spelling of the name may declare again', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/merged.ts': `import { Tool, Other } from './tool.js';
export interface Twice { get(a: string): Tool }
export interface Twice { get(a: number): { run(): void } }
export class Both { get(_: string): Tool { return new Tool(); } }
export interface Both { get(a: number, b: number): { run(): void } }
export abstract class Quoted { 'get'(a: number): Other; get(a: string): Tool; get(_: unknown): Tool | Other { return new Tool(); } }
export abstract class Bracketed { ['get'](a: number): Other; get(a: string): Tool; get(_: unknown): Tool | Other { return new Tool(); } }
const key = 'get' as const;
export abstract class Computed { abstract [key](a: number): Other; abstract get(a: string): Tool; }
export class Once { get(): Tool { return new Tool(); } }
`,
    });

    await expectMemberTypes(dir, ['src/merged.ts:Once.get() is src/tool.ts:Tool']);
  });

  it('stops at a subclass that declares the method with a quoted or a computed name (D183)', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/sub.ts': `import { Tool, Other } from './tool.js';
export class Parent { make(): Tool { return new Tool(); } }
export class Quoted extends Parent { override 'make'(): Other { return new Other(); } }
export class Bracketed extends Parent { override ['make'](): Other { return new Other(); } }
const key = 'make' as const;
export class Computed extends Parent { override [key](): Other { return new Other(); } }
export class Plain extends Parent {}
`,
      'src/use.ts': `import type { Bracketed, Computed, Plain, Quoted } from './sub.js';
export function quoted(c: Quoted): void { c.make().run(); }
export function bracketed(c: Bracketed): void { c.make().run(); }
export function computed(c: Computed): void { c.make().run(); }
export function plain(c: Plain): void { c.make().run(); }
`,
    });

    await expectEdges(
      dir,
      [
        // The rows of those methods are named as they are written.
        "POTENTIAL_CALL src/sub.ts:Bracketed.['make'] -> src/tool.ts:Other",
        'POTENTIAL_CALL src/sub.ts:Computed.[key] -> src/tool.ts:Other',
        'POTENTIAL_CALL src/sub.ts:Parent.make -> src/tool.ts:Tool',
        "POTENTIAL_CALL src/sub.ts:Quoted.'make' -> src/tool.ts:Other",
        'POTENTIAL_CALL src/use.ts:plain -> src/sub.ts:Parent.make',
        'POTENTIAL_CALL src/use.ts:plain -> src/tool.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads no class out of an intersection that begins with a type parameter or `this` (D184)', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/box.ts': `import type { Tool, Other } from './tool.js';
export class Box<T> {
  both(): T & Other { throw new Error(); }
  field!: T & Other;
  and(): this & Other { throw new Error(); }
  wrapped(): Readonly<T> & Other { throw new Error(); }
  later(): Promise<T & Other> { throw new Error(); }
  known(): Tool & Other { throw new Error(); }
  run(): void {}
}
`,
    });

    await expectMemberTypes(dir, ['src/box.ts:Box.known() is src/tool.ts:Tool', 'src/box.ts:Box.known() is src/tool.ts:Other, part 1']);
  });

  it('reads no member of an awaited value whose type has a `then`', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/then.ts': `import type { Tool } from './tool.js';
export class Thenable { then(_: (t: Tool) => void): void {} run(): void {} }
export class Below extends Thenable {}
export interface Deferred extends Promise<Tool> { run(): void }
export class Maker {
  field!: Thenable;
  thenable(): Thenable { return new Thenable(); }
  below(): Below { return new Below(); }
  later(): Promise<Thenable> { return Promise.resolve(new Thenable()); }
  deferred(): Deferred { throw new Error(); }
}
`,
      'src/use.ts': `import type { Maker } from './then.js';
export async function awaited(m: Maker): Promise<void> { (await m.thenable()).run(); (await m.below()).run(); (await m.later()).run(); (await m.deferred()).run(); (await m.field).run(); }
export function notAwaited(m: Maker): void { m.thenable().run(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/then.ts:Maker.below -> src/then.ts:Below',
        'POTENTIAL_CALL src/then.ts:Maker.later -> src/then.ts:Thenable',
        'POTENTIAL_CALL src/then.ts:Maker.thenable -> src/then.ts:Thenable',
        'POTENTIAL_CALL src/use.ts:awaited -> src/then.ts:Maker.below',
        'POTENTIAL_CALL src/use.ts:awaited -> src/then.ts:Maker.deferred',
        'POTENTIAL_CALL src/use.ts:awaited -> src/then.ts:Maker.later',
        'POTENTIAL_CALL src/use.ts:awaited -> src/then.ts:Maker.thenable',
        'POTENTIAL_CALL src/use.ts:notAwaited -> src/then.ts:Maker.thenable',
        'POTENTIAL_CALL src/use.ts:notAwaited -> src/then.ts:Thenable.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it.each([
    { name: 'the method is declared to return another type', after: 'make(): Other { return new Other(); }', edges: ['-> src/maker.ts:Maker.make', '-> src/tool.ts:Other.run'] },
    { name: 'the method loses its return type', after: 'make() { return new Tool(); }', edges: ['-> src/maker.ts:Maker.make'] },
    { name: 'the method comes to return a promise', after: 'make(): Promise<Tool> { return Promise.resolve(new Tool()); }', edges: ['-> src/maker.ts:Maker.make'] },
    { name: 'the method comes to return `this`', after: 'make(): this { return this; } run(): void {}', edges: ['-> src/maker.ts:Maker.make', '-> src/maker.ts:Maker.run'] },
    { name: 'the method becomes a field', after: 'make!: Tool;', edges: [] },
  ])('follows the chain in an incremental run when $name', async ({ after, edges }) => {
    const maker = (make: string): string => `import { Tool, Other } from './tool.js';\nexport class Maker { ${make} }\nexport type Keep = Tool | Other;\n`;
    // The caller sorts before the file it reads in one project and after it in the other.
    for (const caller of ['a-use.ts', 'z-use.ts']) {
      const project = makeProject('member-call-chain-incremental');
      try {
        writeFiles(project, {
          'src/tool.ts': TOOL,
          'src/maker.ts': maker('make(): Tool { return new Tool(); }'),
          [`src/${caller}`]: `import type { Maker } from './maker.js';\nexport function onParam(m: Maker): void { m.make().run(); }\n`,
        });
        await indexIncremental(project);

        editFile(project, 'src/maker.ts', maker(after));
        await indexIncremental(project);

        const made = after.includes('new Tool()') ? ['POTENTIAL_CALL src/maker.ts:Maker.make -> src/tool.ts:Tool'] : after.includes('new Other()') ? ['POTENTIAL_CALL src/maker.ts:Maker.make -> src/tool.ts:Other'] : [];
        await expectStoredEdges(project, [...made, ...edges.map((edge) => `POTENTIAL_CALL src/${caller}:onParam ${edge}`)], ['POTENTIAL_CALL']);
        await expectGraphEqualsFullIndex(project);
      } finally {
        rmSync(project, { recursive: true, force: true });
      }
    }
  });

  // A key that is a call of `Symbol` evaluates to a symbol, which no method name
  // read after a dot can equal (D218); the walk may pass through such a member.
  const K_WITH = (key: string): string => `export class K {
  static make(_: string): K { return new K(); }
  show(): void {}
  ${key}() {}
}
`;
  const K_USE = `import { K } from './k.js';
export function chain(): void { K.make('a').show(); }
export function local(): void { const k = K.make('a'); k.show(); }
`;
  const K_USE_EDGES = [
    'POTENTIAL_CALL src/use.ts:chain -> src/k.ts:K.make',
    'POTENTIAL_CALL src/use.ts:chain -> src/k.ts:K.show',
    'POTENTIAL_CALL src/use.ts:local -> src/k.ts:K.make',
    'POTENTIAL_CALL src/use.ts:local -> src/k.ts:K.show',
  ];

  it.each([["[Symbol.for('x')]"], ["[Symbol('x')]"]])('walks through a class whose method is named %s (D218)', async (key) => {
    writeFiles(dir, { 'src/k.ts': K_WITH(key), 'src/use.ts': K_USE });

    await expectEdges(dir, ['POTENTIAL_CALL src/k.ts:K.make -> src/k.ts:K', ...K_USE_EDGES], ['POTENTIAL_CALL']);
  });

  it('still stops at a class whose method is named by an identifier that may hold a symbol (D218)', async () => {
    writeFiles(dir, { 'src/k.ts': `const s = Symbol('x');\n${K_WITH('[s]')}`, 'src/use.ts': K_USE });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/k.ts:K.make -> src/k.ts:K',
        'POTENTIAL_CALL src/use.ts:chain -> src/k.ts:K.make',
        'POTENTIAL_CALL src/use.ts:local -> src/k.ts:K.make',
      ],
      ['POTENTIAL_CALL'],
    );
  });
  // A name imported with `import type` is a type only; a value of the file with
  // the same name is what a call on it reaches, not the module's class (D178).
  const T_TOOL = 'export class Tool { build(): void {} static make(): void {} }\n';
  const T_OTHER = 'export class Other { build(): void {} }\n';

  it.each([
    ['import type { Tool }', "import type { Tool } from './tool.js';"],
    ['import { type Tool }', "import { type Tool } from './tool.js';"],
  ])('does not read a value of the file as the class of %s (D178)', async (_label, importLine) => {
    writeFiles(dir, {
      'src/tool.ts': T_TOOL,
      'src/other.ts': T_OTHER,
      'src/use.ts': `${importLine}
import { Other } from './other.js';
const Tool = Other;
export function named(): void {
  const c = new Tool();
  c.build();
}
export function direct(): void {
  new Tool().build();
}
export function stat(): void {
  Tool.make();
}
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it('resolves a type annotation to the type-only import, beside a value of the same name (D178)', async () => {
    writeFiles(dir, {
      'src/tool.ts': T_TOOL,
      'src/other.ts': T_OTHER,
      'src/use.ts': `import type { Tool } from './tool.js';
import { Other } from './other.js';
const Tool = Other;
export function typed(x: Tool): void {
  x.build();
}
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:typed -> src/tool.ts:Tool.build'], ['POTENTIAL_CALL']);
  });

  it('still resolves a type annotation to the class a type-only import names (D178)', async () => {
    writeFiles(dir, {
      'src/tool.ts': T_TOOL,
      'src/use.ts': `import type { Tool } from './tool.js';
export function typed(x: Tool): void {
  x.build();
}
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:typed -> src/tool.ts:Tool.build'], ['POTENTIAL_CALL']);
  });
});
