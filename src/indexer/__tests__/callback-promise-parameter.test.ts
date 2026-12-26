import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// P (L7-P). A `.then` callback takes the value its `Promise<X>` receiver
// holds: `p.then((t) => t.run())` makes `t` a `Tool` when `p` is a
// `Promise<Tool>`. The s68 diagnosis measured 145 such pairs.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} dispose(): void {} }
export class Other { run(): void {} }
`;

describe('a then callback parameter (P)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('callback-promise');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes the value the Promise the receiver is declared with holds', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Other, Tool } from './types.js';

export function fromAParameter(p: Promise<Tool>): void { void p.then((t) => t.run()); }

export class Pending {
  ready!: Promise<Tool>;
  each(): void { void this.ready.then((t) => t.run()); }
}

export class WithProperty {
  constructor(private readonly ready: Promise<Tool>) {}
  each(): void { void this.ready.then((t) => t.run()); }
}

export function aFunctionExpression(p: Promise<Tool>): void { void p.then(function (t) { t.run(); }); }

// Its own annotation wins over what the promise holds.
export function anAnnotation(p: Promise<Tool>): void { void p.then((t: Other) => t.run()); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:Pending.each -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:WithProperty.each -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aFunctionExpression -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:anAnnotation -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:fromAParameter -> src/types.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge for another method, another position, or a value that names no one class', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Tool } from './types.js';

export function aCatch(p: Promise<Tool>): void { void p.catch((e) => e.run()); }
export function theSecondArgument(p: Promise<Tool>): void { void p.then((t) => t.run(), (e) => e.dispose()); }
export function aUnion(p: Promise<Tool | { run(): void }>): void { void p.then((t) => t.run()); }
export function aVoid(p: Promise<void>): void { void p.then((t) => t.run()); }
export function anArray(p: Promise<Tool[]>): void { void p.then((t) => t.run()); }
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:theSecondArgument -> src/types.ts:Tool.run'], ['POTENTIAL_CALL']);
  });

  it('reads a file-declared Promise by its own then, not by the library one', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/declared.ts': `import type { Other, Tool } from './types.js';

class Promise<T> {
  then(cb: (x: Other) => void): void { void cb; }
}

export function use(p: Promise<Tool>): void { p.then((x) => x.run()); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/declared.ts:use -> src/declared.ts:Promise.then',
        'POTENTIAL_CALL src/declared.ts:use -> src/types.ts:Other.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });
});
