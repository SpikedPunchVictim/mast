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
