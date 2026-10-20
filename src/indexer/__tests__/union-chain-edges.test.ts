import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  editFile,
  expectEdges,
  expectGraphEqualsFullIndex,
  indexFull,
  indexIncremental,
  makeProject,
  writeFiles,
} from './graph-fixture.js';

// ---------------------------------------------------------------------------
// L8-F2 (R-23). A union reached anywhere but on the receiver's own annotation:
// a property, a declared method return, or a local constant set from one. The
// s68 diagnosis measured 1,197 pairs without guard text and ranked it 5.
//
// The union is stored as ONE_OF alias -> member. The walk that ends on it must
// read every member rather than refuse because they do not share one
// declaration — the same several-edges record a union written on the receiver
// already produces (D197).
// ---------------------------------------------------------------------------

const TYPES = `export interface Exec { own(): void }
export interface Load { own(): void }
export type Ctx = Exec | Load;
export class Factory {
  when!: Ctx;
  get(): Ctx { return this.when; }
}
`;

describe('a union reached through a chain (L8-F2)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('union-chain');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads every member when the union is a property, a return or a local from one', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Ctx } from './types.js';
import { Factory } from './types.js';

// The control: the annotation on the receiver itself already works.
export function annotated(c: Ctx): void { c.own(); }
// A property whose declared type is the union.
export function property(f: Factory): void { f.when.own(); }
// A method whose declared return type is the union.
export function returned(f: Factory): void { f.get().own(); }
// A local constant set from that method.
export function localFromCall(f: Factory): void { const c = f.get(); c.own(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL (one of 2) src/use.ts:annotated -> src/types.ts:Exec.own',
        'POTENTIAL_CALL (one of 2) src/use.ts:annotated -> src/types.ts:Load.own',
        'POTENTIAL_CALL (one of 2) src/use.ts:localFromCall -> src/types.ts:Exec.own',
        'POTENTIAL_CALL (one of 2) src/use.ts:localFromCall -> src/types.ts:Load.own',
        'POTENTIAL_CALL src/use.ts:localFromCall -> src/types.ts:Factory.get',
        'POTENTIAL_CALL (one of 2) src/use.ts:property -> src/types.ts:Exec.own',
        'POTENTIAL_CALL (one of 2) src/use.ts:property -> src/types.ts:Load.own',
        'POTENTIAL_CALL (one of 2) src/use.ts:returned -> src/types.ts:Exec.own',
        'POTENTIAL_CALL (one of 2) src/use.ts:returned -> src/types.ts:Load.own',
        'POTENTIAL_CALL src/use.ts:returned -> src/types.ts:Factory.get',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores none when one member does not declare the member', async () => {
    writeFiles(dir, {
      'src/types.ts': `export interface Exec { own(): void }
export interface Quiet { quiet(): void }
export type Mixed = Exec | Quiet;
export class Factory {
  get(): Mixed { return { own() {}, quiet() {} }; }
}
`,
      'src/use.ts': `import { Factory } from './types.js';
export function returned(f: Factory): void { f.get().own(); }
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/use.ts:returned -> src/types.ts:Factory.get'],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores one edge when two members share the declaration', async () => {
    writeFiles(dir, {
      'src/types.ts': `export interface Exec { own(): void }
export interface SubExec extends Exec { extra(): void }
export type Ctx = Exec | SubExec;
export class Factory {
  get(): Ctx { return null as never; }
}
`,
      'src/use.ts': `import { Factory } from './types.js';
export function returned(f: Factory): void { f.get().own(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:returned -> src/types.ts:Exec.own',
        'POTENTIAL_CALL src/use.ts:returned -> src/types.ts:Factory.get',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores none when the receiver is tested before the call, and all when it is not', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class A { own(): void {} }
export class B { own(): void {} }
export type Ctx = A | B;
export class Factory {
  get(): Ctx { return new A(); }
}
`,
      'src/use.ts': `import { A, Factory } from './types.js';
export function guarded(f: Factory): void {
  const c = f.get();
  if (c instanceof A) c.own();
}
export function unguarded(f: Factory): void {
  const c = f.get();
  c.own();
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/types.ts:Factory.get -> src/types.ts:A',
        'POTENTIAL_CALL src/use.ts:guarded -> src/types.ts:Factory.get',
        'POTENTIAL_CALL (one of 2) src/use.ts:unguarded -> src/types.ts:A.own',
        'POTENTIAL_CALL (one of 2) src/use.ts:unguarded -> src/types.ts:B.own',
        'POTENTIAL_CALL src/use.ts:unguarded -> src/types.ts:Factory.get',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('is repaired when the union alias changes in a file it does not call', async () => {
    writeFiles(dir, {
      'src/types.ts': `export interface Exec { own(): void }
export interface Load { own(): void }
export interface More { own(): void }
`,
      'src/alias.ts': `import type { Exec, Load } from './types.js';
export type Ctx = Exec | Load;
`,
      'src/factory.ts': `import type { Ctx } from './alias.js';
export class Factory {
  when!: Ctx;
  get(): Ctx { return this.when; }
}
`,
      'src/use.ts': `import { Factory } from './factory.js';
export function returned(f: Factory): void { f.get().own(); }
`,
    });
    await indexFull(dir);

    editFile(
      dir,
      'src/alias.ts',
      `import type { Exec, Load, More } from './types.js';
export type Ctx = Exec | Load | More;
`,
    );
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });
});
