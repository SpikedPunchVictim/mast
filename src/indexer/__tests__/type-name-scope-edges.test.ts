import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// The type a parameter or a field is annotated with is a name, and a name is
// read where it is written: a type parameter, or a class, interface or alias
// declared in a function, is not the top-level declaration that shares its
// name (D169).
// ---------------------------------------------------------------------------

const STORE = `export class Store { get(k: string): string { return k; } }
`;

describe('a receiver annotated with a type name the file also declares at top level', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('type-name-scope-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is the top-level declaration when nothing nearer declares the name', async () => {
    writeFiles(dir, {
      'src/shadow.ts': `${STORE}export function plain(s: Store): void { s.get('a'); }
export function inArrow(): void { const f = (s: Store): void => { s.get('a'); }; f(new Store()); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/shadow.ts:inArrow -> src/shadow.ts:Store',
        'POTENTIAL_CALL src/shadow.ts:inArrow -> src/shadow.ts:Store.get',
        'POTENTIAL_CALL src/shadow.ts:plain -> src/shadow.ts:Store.get',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('is not the top-level declaration when the name is a type parameter of the function, the method or the class', async () => {
    writeFiles(dir, {
      'src/shadow.ts': `${STORE}type Getter = { get(k: string): string };
export function generic<Store extends Getter>(s: Store): void { s.get('a'); }
export function nestedGeneric(): void { const f = <Store extends Getter>(s: Store): void => { s.get('a'); }; void f; }
export function outerGeneric<Store extends Getter>(): void { const f = (s: Store): void => { s.get('a'); }; void f; }
export class Box<Store extends Getter> {
  private held: Store;
  constructor(private readonly given: Store) { this.held = given; }
  viaField(): void { this.held.get('a'); this.given.get('a'); }
  viaParam(s: Store): void { s.get('a'); }
}
export class Plain {
  viaOwn<Store extends Getter>(s: Store): void { s.get('a'); }
}
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it('is not the top-level declaration when a class, an interface or an alias in the function has the name', async () => {
    writeFiles(dir, {
      'src/shadow.ts': `${STORE}export function nestedClass(): void {
  class Store { get(k: string): number { return k.length; } }
  const f = (s: Store): void => { s.get('a'); };
  void f;
}
export function nestedInterface(): void {
  interface Store { get(k: string): number }
  const f = (s: Store): void => { s.get('a'); };
  void f;
}
export function nestedAlias(): void {
  if (Date.now() > 0) {
    type Store = { get(k: string): number };
    const f = (s: Store): void => { s.get('a'); };
    void f;
  }
}
export function inCase(n: number): void {
  switch (n) {
    case 1:
      interface Store { get(k: string): number }
      const f = (s: Store): void => { s.get('a'); };
      void f;
  }
}
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  // A decorator is outside what it is on: the type parameters of a class are
  // not in reach of the class's decorators, nor a method's of its parameters'.
  // A member's decorator is inside the class.
  it('reads a decorator\'s names outside the declaration it is on', async () => {
    writeFiles(dir, {
      'src/shadow.ts': `${STORE}type Getter = { get(k: string): number };
function dec(cb: unknown): ClassDecorator { void cb; return () => {}; }
function pdec(cb: unknown): ParameterDecorator { void cb; return () => {}; }
function mdec(cb: unknown): MethodDecorator { void cb; return () => {}; }
@dec((s: Store) => s.get('a'))
class OnClass<Store extends Getter> { held!: Store; }
void OnClass;
export class OnParameter {
  m<Store extends Getter>(@pdec((s: Store) => s.get('a')) p: number): void { void p; }
}
export class OnMember<Store extends Getter> {
  @mdec((s: Store) => s.get('a'))
  m(): void {}
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/shadow.ts:OnClass -> src/shadow.ts:Store.get',
        'POTENTIAL_CALL src/shadow.ts:OnClass -> src/shadow.ts:dec',
        'POTENTIAL_CALL src/shadow.ts:OnMember.m -> src/shadow.ts:mdec',
        'POTENTIAL_CALL src/shadow.ts:OnParameter.m -> src/shadow.ts:Store.get',
        'POTENTIAL_CALL src/shadow.ts:OnParameter.m -> src/shadow.ts:pdec',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('is the top-level declaration outside the block that declares the name again', async () => {
    writeFiles(dir, {
      'src/shadow.ts': `${STORE}export function beside(): void {
  if (Date.now() > 0) {
    class Store { get(k: string): number { return k.length; } }
    void Store;
  }
  const f = (s: Store): void => { s.get('a'); };
  void f;
}
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/shadow.ts:beside -> src/shadow.ts:Store.get'], ['POTENTIAL_CALL']);
  });
});
