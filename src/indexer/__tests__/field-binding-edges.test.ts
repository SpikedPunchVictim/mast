import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// What a field, a parameter property or a parameter holds, when its
// declaration says so in a form other than one plain type name: `= new X()`
// with no annotation, `X | null`, a constructor parameter marked `readonly`
// only, and a type parameter constrained to a class (s20).
// ---------------------------------------------------------------------------

const STORE = `export class Store { get(k: string): string { return k; } static open(): number { return 1; } }
export class Other { get(k: string): number { return k.length; } }
`;

describe('a receiver whose declaration says what it holds without one plain type name', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('field-binding-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads a field with no annotation that is set from `new X()` as an X', async () => {
    writeFiles(dir, {
      'src/store.ts': STORE,
      'src/box.ts': `import { Store } from './store.js';
export class Box {
  private store = new Store();
  static shared = new Store();
  viaField(): void { this.store.get('a'); }
  static viaStatic(): void { this.shared.get('a'); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/box.ts:Box -> src/store.ts:Store',
        'POTENTIAL_CALL src/box.ts:Box.viaField -> src/store.ts:Store.get',
        'POTENTIAL_CALL src/box.ts:Box.viaStatic -> src/store.ts:Store.get',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads the annotation and not the initializer when a field has both, and nothing from a call that does not return a class (a function that does is read: field-from-call-edges)', async () => {
    writeFiles(dir, {
      'src/store.ts': STORE,
      'src/box.ts': `import * as stores from './store.js';
import { Store, Other } from './store.js';
function make(): Store { return new Store(); }
export class Box {
  private annotated: Other = new Store() as unknown as Other;
  private made = make();
  private viaNamespace = new stores.Store();
  private opened = Store.open();
  static onClass = new Store();
  a(): void { this.annotated.get('a'); }
  b(): void { this.made.get('a'); }
  c(): void { this.viaNamespace.get('a'); }
  d(): void { this.opened.get('a'); }
  e(): void { (this as unknown as { onClass: Store }).onClass.get('a'); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/box.ts:Box -> src/box.ts:make',
        'POTENTIAL_CALL src/box.ts:Box -> src/store.ts:Store',
        'POTENTIAL_CALL src/box.ts:Box -> src/store.ts:Store.open',
        'POTENTIAL_CALL src/box.ts:Box.a -> src/store.ts:Other.get',
        'POTENTIAL_CALL src/box.ts:Box.b -> src/store.ts:Store.get',
        'POTENTIAL_CALL src/box.ts:make -> src/store.ts:Store',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads `X | null`, `X | undefined` and `(X)` as X, on a field, a parameter property, a parameter and a nested parameter', async () => {
    writeFiles(dir, {
      'src/store.ts': STORE,
      'src/box.ts': `import { Store } from './store.js';
export class Box {
  private maybe: Store | null = null;
  private later: Store | undefined;
  constructor(private readonly given: (Store) | null | undefined) {}
  viaField(): void { this.maybe?.get('a'); }
  viaLater(): void { this.later?.get('a'); }
  viaGiven(): void { this.given?.get('a'); }
  viaParam(s: Store | undefined): void { s?.get('a'); }
  viaNested(): void { const f = (s: Store | null): void => { s?.get('a'); }; void f; }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/box.ts:Box.viaField -> src/store.ts:Store.get',
        'POTENTIAL_CALL src/box.ts:Box.viaGiven -> src/store.ts:Store.get',
        'POTENTIAL_CALL src/box.ts:Box.viaLater -> src/store.ts:Store.get',
        'POTENTIAL_CALL src/box.ts:Box.viaNested -> src/store.ts:Store.get',
        'POTENTIAL_CALL src/box.ts:Box.viaParam -> src/store.ts:Store.get',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads each class of a union of two, and none from `typeof X` or from an object type', async () => {
    writeFiles(dir, {
      'src/store.ts': STORE,
      'src/box.ts': `import { Store, Other } from './store.js';
export class Box {
  private either: Store | Other = new Store();
  private theClass: typeof Store = Store;
  private shaped: { get(k: string): string } = new Store();
  a(): void { this.either.get('a'); }
  b(): void { this.theClass.open(); }
  c(): void { this.shaped.get('a'); }
  d(theClass: typeof Store): void { theClass.open(); }
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/box.ts:Box.a -> src/store.ts:Other.get',
      'POTENTIAL_CALL (one of 2) src/box.ts:Box.a -> src/store.ts:Store.get',
      'POTENTIAL_CALL src/box.ts:Box -> src/store.ts:Store',
    ], ['POTENTIAL_CALL']);
  });

  it('reads a constructor parameter marked `readonly` only as a field, and any parameter property by its bare name in the constructor', async () => {
    writeFiles(dir, {
      'src/store.ts': STORE,
      'src/box.ts': `import { Store, Other } from './store.js';
export class Box {
  constructor(readonly store: Store, private kept: Other, plain: Store) { kept.get('a'); plain.get('b'); }
  viaReadonly(): void { this.store.get('a'); }
  notAField(): void { (this as unknown as { plain: Store }).plain.get('a'); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/box.ts:Box.constructor -> src/store.ts:Other.get',
        'POTENTIAL_CALL src/box.ts:Box.constructor -> src/store.ts:Store.get',
        'POTENTIAL_CALL src/box.ts:Box.viaReadonly -> src/store.ts:Store.get',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads a type parameter constrained to a class as that class', async () => {
    writeFiles(dir, {
      'src/store.ts': STORE,
      'src/box.ts': `import { Store } from './store.js';
export function constrained<T extends Store>(s: T): void { s.get('a'); }
export function free<T>(s: T): void { (s as unknown as Store).get('a'); }
export class Box<T extends Store> {
  constructor(private readonly held: T) {}
  viaField(): void { this.held.get('a'); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/box.ts:Box.viaField -> src/store.ts:Store.get',
        'POTENTIAL_CALL src/box.ts:constrained -> src/store.ts:Store.get',
      ],
      ['POTENTIAL_CALL'],
    );
  });
});
