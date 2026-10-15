import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A function may say what its `this` is: `function run(this: Context) {}`.
// `this.m()` in it is then a call on a receiver of that type, as a call on any
// other annotated parameter is (adr/proposals/checker-widening, "A `this`
// parameter").
// ---------------------------------------------------------------------------

const CONTEXT = `export interface Context {
  getInput(): string;
  helpers: { request(): void };
}
`;

describe('a call on `this` in a function with a `this` parameter', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('this-parameter-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('goes to the method of the parameter\'s type, from a function and from an arrow in it', async () => {
    writeFiles(dir, {
      'src/context.ts': CONTEXT,
      'src/use.ts': `import type { Context } from './context.js';
export function run(this: Context): void { this.getInput(); }
export function later(this: Context): void { [1].forEach(() => this.getInput()); }
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/use.ts:later -> src/context.ts:Context.getInput', 'POTENTIAL_CALL src/use.ts:run -> src/context.ts:Context.getInput'],
      ['POTENTIAL_CALL'],
    );
  });

  it('goes to the parameter\'s type and not to the class the method is written in', async () => {
    writeFiles(dir, {
      'src/context.ts': CONTEXT,
      'src/node.ts': `import type { Context } from './context.js';
export class Node {
  getInput(): string { return ''; }
  execute(this: Context): void { this.getInput(); }
  plain(): void { this.getInput(); }
  // a type with no name: the receiver is still not the class
  loose(this: { getInput(): string }): void { this.getInput(); }
}
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/node.ts:Node.execute -> src/context.ts:Context.getInput', 'POTENTIAL_CALL src/node.ts:Node.plain -> src/node.ts:Node.getInput'],
      ['POTENTIAL_CALL'],
    );
  });

  it('does not read a field of the class the method is written in', async () => {
    writeFiles(dir, {
      'src/context.ts': CONTEXT,
      'src/node.ts': `import type { Context } from './context.js';
export class Client { request(): void {} }
export class Node {
  private helpers: Client = new Client();
  execute(this: Context): void { this.helpers.request(); }
  plain(): void { this.helpers.request(); }
}
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/node.ts:Node -> src/node.ts:Client', 'POTENTIAL_CALL src/node.ts:Node.plain -> src/node.ts:Client.request'],
      ['POTENTIAL_CALL'],
    );
  });

  // typeorm's `static count<T>(this: { new (): T } & typeof BaseEntity)`: the type has
  // no one name, and says the receiver is the class.
  it('leaves `this` as the class when the parameter\'s type is written with `typeof` the class', async () => {
    writeFiles(dir, {
      'src/entity.ts': `export class Entity {
  static repo(): string { return ''; }
  static count<T extends Entity>(this: { new (): T } & typeof Entity): string { return this.repo(); }
}
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/entity.ts:Entity.count -> src/entity.ts:Entity.repo'], ['POTENTIAL_CALL']);
  });

  // Each of these says `this` is the class, or something made of it: what the
  // class declares is what the call reaches.
  it('leaves `this` as the class when the parameter\'s type names the class or the class above it', async () => {
    writeFiles(dir, {
      'src/foo.ts': `export class Dep { m(): void {} }
export class Base { static bs(): void {} }
export class Foo extends Base {
  dep: Dep = new Dep();
  a(): void {}
  static make(): void {}
  selfThis(this: this): void { this.a(); this.dep.m(); }
  selfReadonly(this: Readonly<Foo>): void { this.a(); this.dep.m(); }
  selfNamed(this: Foo): void { this.a(); this.dep.m(); }
  selfInter(this: Foo & { x: number }): void { this.a(); }
  static viaTypeParam<T extends typeof Foo>(this: T): void { this.make(); }
  static viaParent(this: typeof Base): void { this.bs(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/foo.ts:Foo -> src/foo.ts:Dep',
        'POTENTIAL_CALL src/foo.ts:Foo.selfInter -> src/foo.ts:Foo.a',
        'POTENTIAL_CALL src/foo.ts:Foo.selfNamed -> src/foo.ts:Dep.m',
        'POTENTIAL_CALL src/foo.ts:Foo.selfNamed -> src/foo.ts:Foo.a',
        'POTENTIAL_CALL src/foo.ts:Foo.selfReadonly -> src/foo.ts:Dep.m',
        'POTENTIAL_CALL src/foo.ts:Foo.selfReadonly -> src/foo.ts:Foo.a',
        'POTENTIAL_CALL src/foo.ts:Foo.selfThis -> src/foo.ts:Dep.m',
        'POTENTIAL_CALL src/foo.ts:Foo.selfThis -> src/foo.ts:Foo.a',
        'POTENTIAL_CALL src/foo.ts:Foo.viaParent -> src/foo.ts:Base.bs',
        'POTENTIAL_CALL src/foo.ts:Foo.viaTypeParam -> src/foo.ts:Foo.make',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // vscode's `static createInContents<T extends DomWidget>(this: DomWidgetCtor<T>)`:
  // the class is in a type parameter that is not the type of `this`.
  it('does not leave `this` as the class for a type parameter the parameter\'s type only uses', async () => {
    writeFiles(dir, {
      'src/widget.ts': `export type Ctor<T> = { new (): T; mount(): void };
export class Widget {
  static mount(): void {}
  static create<T extends Widget>(this: Ctor<T>): void { this.mount(); }
}
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  // D171. The type says which side of which class `this` is, and the method it
  // is written in does not: an instance in a static, the class in an instance
  // method, another class that only holds this one.
  it('goes to the side and the class the parameter\'s type says, whatever the method it is written in', async () => {
    writeFiles(dir, {
      'src/model.ts': `export class Holder<T> { constructor(public inner: T) {} held(): void {} onClass(): void {} }
export class Model {
  static onClass(): void {}
  onInstance(): void {}
  static viaInstanceType(this: InstanceType<typeof Model>): void { this.onInstance(); this.onClass(); }
  static viaInstance(this: Model): void { this.onInstance(); this.onClass(); }
  viaCtor(this: typeof Model): void { this.onClass(); this.onInstance(); }
  static wrapped(this: Holder<typeof Model>): void { this.held(); this.onClass(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/model.ts:Model.viaCtor -> src/model.ts:Model.onClass',
        'POTENTIAL_CALL src/model.ts:Model.viaInstance -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:Model.viaInstanceType -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:Model.wrapped -> src/model.ts:Holder.held',
        'POTENTIAL_CALL src/model.ts:Model.wrapped -> src/model.ts:Holder.onClass',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads `typeof` a class and a wrapper of one in a function outside any class', async () => {
    writeFiles(dir, {
      'src/model.ts': `export class Model {
  static onClass(): void {}
  onInstance(): void {}
}
export function onCtor(this: typeof Model): void { this.onClass(); this.onInstance(); }
export function onReadonly(this: Readonly<Model>): void { this.onInstance(); this.onClass(); }
export function onRequired(this: Required<Model>): void { this.onInstance(); }
export function onPartial(this: Partial<Model>): void { this.onInstance(); }
export function onNonNullable(this: NonNullable<Model>): void { this.onInstance(); }
export function onPick(this: Pick<Model, 'onInstance'>): void { this.onInstance(); }
export function onOmit(this: Omit<Model, 'x'>): void { this.onInstance(); }
export function onCtorPick(this: Pick<typeof Model, 'onClass'>): void { this.onClass(); }
export function onMade(this: InstanceType<typeof Model>): void { this.onInstance(); }
export function onOptional(this: Model | undefined): void { this?.onInstance(); }
export function onComment(this: /* self */ Model): void { this.onInstance(); }
export function onConstrained<T extends Pick<Model, 'onInstance'>>(this: T): void { this.onInstance(); }
export function onParens(this: (Model)): void { this.onInstance(); }
export function onNull(this: Model | null): void { this?.onInstance(); }
export function onNullFirst(this: null | undefined | Model): void { this?.onInstance(); }
export function onCommentInside(this: Readonly</* self */ Model>): void { this.onInstance(); }
export function onCommentAfterTypeof(this: typeof /* self */ Model): void { this.onClass(); }
export class Box<T extends /* held */ Model> { read(this: T): void { this.onInstance(); } }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/model.ts:Box.read -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onComment -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onCommentAfterTypeof -> src/model.ts:Model.onClass',
        'POTENTIAL_CALL src/model.ts:onCommentInside -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onConstrained -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onCtor -> src/model.ts:Model.onClass',
        'POTENTIAL_CALL src/model.ts:onCtorPick -> src/model.ts:Model.onClass',
        'POTENTIAL_CALL src/model.ts:onMade -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onNonNullable -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onNull -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onNullFirst -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onOmit -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onOptional -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onPartial -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onParens -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onPick -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onReadonly -> src/model.ts:Model.onInstance',
        'POTENTIAL_CALL src/model.ts:onRequired -> src/model.ts:Model.onInstance',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('has no edge when the type is no one class', async () => {
    writeFiles(dir, {
      'src/model.ts': `export class Model { onInstance(): void {} static onClass(): void {} }
export class Sub extends Model {}
// a union is read when all of it leads to one declaration (union-receiver-edges.test.ts)
export function onEither(this: Model | Sub): void { this.onInstance(); }
// an instance has no instance of its own
export function onMadeOfInstance(this: InstanceType<Model>): void { this.onInstance(); }
// neither compiles, and neither may stop the file from being read
export function onLoop<T extends U, U extends T>(this: T): void { this.onInstance(); }
export function onFree<Sub>(this: Sub): void { this.onInstance(); }
export function onMember(this: typeof ns.Model): void { this.onClass(); }
export function read(this: Model): void { this.onInstance(); }
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/model.ts:onEither -> src/model.ts:Model.onInstance',
      'POTENTIAL_CALL src/model.ts:read -> src/model.ts:Model.onInstance',
    ], ['POTENTIAL_CALL']);
  });

  // The name after \`typeof\` is a value's, and a wrapper's is a type's: each is
  // read where it is written, as any other name is.
  it('does not read a name the function or the file declares again as the class or the wrapper', async () => {
    writeFiles(dir, {
      'src/model.ts': `export class Holder<T> { constructor(public inner: T) {} m(): void {} }
export class Model { m(): void {} static s(): void {} }
export class Other { s(): void {} }
type Partial<T> = Holder<T>;
export function shadowedValue(this: typeof Model, Model: Other): void { this.s(); }
export function shadowedWrapper(this: Partial<Model>): void { this.m(); }
`,
    });

    // The file's `Partial` is an alias of `Holder`, and the member is found there.
    await expectEdges(dir, ['POTENTIAL_CALL src/model.ts:shadowedWrapper -> src/model.ts:Holder.m'], ['POTENTIAL_CALL']);
  });

  it('reads a wrapper as the file\'s own however the file declares or imports a type of the name', async () => {
    const use = (wrapper: string): string => `export class Model { m(): void {} }
export function f(this: ${wrapper}<Model>): void { this.m(); }
`;
    writeFiles(dir, {
      'src/lib.ts': `export class Readonly<T> { constructor(public t: T) {} m(): void {} }\nexport default Readonly;\n`,
      'src/ambient.ts': `declare class Readonly<T> { m(): void; t: T; }\n${use('Readonly')}`,
      'src/exported-ambient.ts': `export declare class Readonly<T> { m(): void; t: T; }\n${use('Readonly')}`,
      'src/exported.ts': `export class Readonly<T> { constructor(public t: T) {} m(): void {} }\n${use('Readonly')}`,
      'src/alias.ts': `import * as lib from './lib.js';\nimport Readonly = lib.Readonly;\n${use('Readonly')}`,
      'src/named.ts': `import { Readonly } from './lib.js';\n${use('Readonly')}`,
      'src/default.ts': `import Readonly from './lib.js';\n${use('Readonly')}`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/ambient.ts:f -> src/ambient.ts:Readonly.m',
        'POTENTIAL_CALL src/default.ts:f -> src/lib.ts:Readonly.m',
        'POTENTIAL_CALL src/exported-ambient.ts:f -> src/exported-ambient.ts:Readonly.m',
        'POTENTIAL_CALL src/exported.ts:f -> src/exported.ts:Readonly.m',
        'POTENTIAL_CALL src/named.ts:f -> src/lib.ts:Readonly.m',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads a wrapper as the library\'s when the file has the name only in a module\'s path or as a function', async () => {
    writeFiles(dir, {
      'src/Partial.ts': `export const x = 1;\n`,
      'src/path.ts': `import { x } from './Partial.js';
export class Model { m(): void {} }
export function f(this: Partial<Model>): void { void x; this.m(); }
`,
      'src/value.ts': `export function Readonly(): void {}
export class Model { m(): void {} }
export function f(this: Readonly<Model>): void { this.m(); }
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/path.ts:f -> src/path.ts:Model.m', 'POTENTIAL_CALL src/value.ts:f -> src/value.ts:Model.m'],
      ['POTENTIAL_CALL'],
    );
  });

  // The compiler reads a method both members declare from the first.
  it('reads an intersection by its first member that names a class', async () => {
    writeFiles(dir, {
      'src/model.ts': `export interface Mixin { m(): void }
export class Model {
  m(): void {}
  mixed(this: Mixin & Model): void { this.m(); }
  own(this: Model & Mixin): void { this.m(); }
  // \`Record\` has no method to read
  loose(this: Record<string, unknown> & Model): void { this.m(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/model.ts:Model.loose -> src/model.ts:Model.m',
        'POTENTIAL_CALL src/model.ts:Model.mixed -> src/model.ts:Mixin.m',
        'POTENTIAL_CALL src/model.ts:Model.own -> src/model.ts:Model.m',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads the `this` type inside the parameter\'s type as the class', async () => {
    writeFiles(dir, {
      'src/model.ts': `export class Model {
  other(): void {}
  wrapped(this: Readonly<this>): void { this.other(); }
  mixed(this: this & { extra: number }): void { this.other(); }
  constrained<T extends this>(this: T): void { this.other(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/model.ts:Model.constrained -> src/model.ts:Model.other',
        'POTENTIAL_CALL src/model.ts:Model.mixed -> src/model.ts:Model.other',
        'POTENTIAL_CALL src/model.ts:Model.wrapped -> src/model.ts:Model.other',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // D172. A field is the class's or an instance's, and \`this.field\` is read
  // on the side \`this\` is.
  it('reads a field on the side of the class that `this` is', async () => {
    writeFiles(dir, {
      'src/m.ts': `export class A { x(): void {} z(): void {} }
export class B { x(): void {} y(): void {} z(): void {} }
export class M {
  repo: B = new B();
  static repo: A = new A();
  static onClass(): void { this.repo.x(); }
  viaCtor(this: typeof M): void { this.repo.x(); }
  static viaInstance(this: M): void { this.repo.x(); }
  plain(): void { this.repo.x(); }
}
export class Init {
  static held: A = new A();
  inst: B = new B();
  static first = this.held.x();
  static later = (): void => this.held.x();
  mine = (): void => this.inst.y();
  // neither compiles: the field is on the other side
  static wrong = (): void => this.inst.z();
  alsoWrong = (): void => this.held.z();
}
export class Given {
  constructor(private readonly repo: B) {}
  static onClass(): void { this.repo.x(); }
  plain(): void { this.repo.y(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/m.ts:Given.plain -> src/m.ts:B.y',
        'POTENTIAL_CALL src/m.ts:Init -> src/m.ts:A',
        'POTENTIAL_CALL src/m.ts:Init -> src/m.ts:A.x',
        'POTENTIAL_CALL src/m.ts:Init -> src/m.ts:B',
        'POTENTIAL_CALL src/m.ts:Init -> src/m.ts:B.y',
        'POTENTIAL_CALL src/m.ts:M -> src/m.ts:A',
        'POTENTIAL_CALL src/m.ts:M -> src/m.ts:B',
        'POTENTIAL_CALL src/m.ts:M.onClass -> src/m.ts:A.x',
        'POTENTIAL_CALL src/m.ts:M.plain -> src/m.ts:B.x',
        'POTENTIAL_CALL src/m.ts:M.viaCtor -> src/m.ts:A.x',
        'POTENTIAL_CALL src/m.ts:M.viaInstance -> src/m.ts:B.x',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('does not take a parameter whose default is `this` for a `this` parameter', async () => {
    writeFiles(dir, {
      'src/b.ts': `export class Opts { m(): void {} }
export class B {
  m(): void {}
  go({ m }: Opts = this): void { void m; this.m(); }
  self(self = this): void { void self; this.m(); }
}
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/b.ts:B.go -> src/b.ts:B.m', 'POTENTIAL_CALL src/b.ts:B.self -> src/b.ts:B.m'], ['POTENTIAL_CALL']);
  });

  it('is not read in a nested function, whose `this` is its own, nor for a member of a member', async () => {
    writeFiles(dir, {
      'src/context.ts': CONTEXT,
      'src/use.ts': `import type { Context } from './context.js';
export function run(this: Context): void {
  function inner(): void { this.getInput(); }
  inner();
  this.helpers.request();
}
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it('is not read as a class when the function has no `this` parameter', async () => {
    writeFiles(dir, {
      'src/context.ts': CONTEXT,
      'src/use.ts': `export function run(): void { this.getInput(); }\n`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });
});
