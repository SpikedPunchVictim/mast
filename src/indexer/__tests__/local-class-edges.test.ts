import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dumpSymbols, expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// L3 (s52 group G01, s64) — a class declared in a function body, or a class
// expression there, has no symbol of its own. A call written in it belongs to
// the nearest declaration around it that has one, as every call in a nested
// function does (D098); the compiler's caller for it is that declaration. What
// `this` is in such a class is the class's, which has no symbol to hold a
// member: a call on `this` or `super` there is placed on nothing.
// ---------------------------------------------------------------------------

const LIB = `export class Svc { go(): void {} stop(): void {} }
export class Tool { stop(): void {} }
export function helper(): void {}
export function other(): void {}
`;

describe('a call in a class declared inside a function', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('local-class-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('belongs to the function around the class', async () => {
    writeFiles(dir, {
      'src/lib.ts': LIB,
      'src/a.ts': `import { helper, Svc } from './lib.js';
export function make(svc: Svc) {
  class Inner {
    run() { return 1; }
    go(arg: Svc) { this.run(); helper(); arg.go(); svc.stop(); }
  }
  return new Inner();
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/a.ts:make -> src/lib.ts:helper',
      'POTENTIAL_CALL src/a.ts:make -> src/lib.ts:Svc.go',
      'POTENTIAL_CALL src/a.ts:make -> src/lib.ts:Svc.stop',
    ]);
  });

  it('belongs to the method around the class, for a class declared in a method', async () => {
    writeFiles(dir, {
      'src/lib.ts': LIB,
      'src/b.ts': `import { helper } from './lib.js';
export class Outer {
  build() {
    return class { m() { helper(); } };
  }
}
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/b.ts:Outer.build -> src/lib.ts:helper']);
  });

  it('belongs to the function around a class expression', async () => {
    writeFiles(dir, {
      'src/lib.ts': LIB,
      'src/c.ts': `import { helper, Svc } from './lib.js';
export function makeExpr() {
  const K = class Named { m(s: Svc) { s.go(); helper(); } };
  return K;
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/c.ts:makeExpr -> src/lib.ts:helper',
      'POTENTIAL_CALL src/c.ts:makeExpr -> src/lib.ts:Svc.go',
    ]);
  });

  it('is not placed on the other function when two functions declare a class of one name', async () => {
    writeFiles(dir, {
      'src/lib.ts': LIB,
      'src/d.ts': `import { helper, other } from './lib.js';
export function one() { class Impl { m() { helper(); } } return new Impl(); }
export function two() { class Impl { m() { other(); } } return new Impl(); }
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/d.ts:one -> src/lib.ts:helper',
      'POTENTIAL_CALL src/d.ts:two -> src/lib.ts:other',
    ]);
  });

  it('reads this and super as the class own, not the class around', async () => {
    writeFiles(dir, {
      'src/lib.ts': LIB,
      'src/e.ts': `import { Svc } from './lib.js';
export class Outer extends Svc {
  run(): void {}
  build() {
    class Local extends Svc {
      v = this.run();
      run() {}
      go() { this.run(); super.stop(); const self = this; self.run(); }
    }
    return Local;
  }
}
`,
    });

    // The only edge is Outer's own heritage; the local class's is not stored.
    await expectEdges(dir, ['EXTENDS src/e.ts:Outer -> src/lib.ts:Svc']);
  });

  it('reads a name the class declares as the class declares it', async () => {
    writeFiles(dir, {
      'src/lib.ts': LIB,
      'src/f.ts': `import { helper, Svc, Tool } from './lib.js';
export function shadow(svc: Svc) {
  class Inner {
    m(svc: Tool, helper: () => void) { svc.stop(); helper(); }
    n() { const t = new Tool(); t.stop(); }
  }
  return Inner;
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/f.ts:shadow -> src/lib.ts:Tool',
      'POTENTIAL_CALL src/f.ts:shadow -> src/lib.ts:Tool.stop',
    ]);
  });

  it('is not a symbol of the file', async () => {
    writeFiles(dir, {
      'src/lib.ts': LIB,
      'src/g.ts': `import { helper } from './lib.js';
export function make() { class Inner { run() { helper(); } } return new Inner(); }
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/g.ts:make -> src/lib.ts:helper']);
    expect((await dumpSymbols(dir)).filter((s) => s.includes('Inner'))).toEqual([]);
  });
});
