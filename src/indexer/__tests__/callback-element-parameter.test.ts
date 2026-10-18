import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// R-26 (L7-A). A callback parameter with no annotation passed to an array
// method takes the element type its receiver's annotation writes:
// `tools.forEach((t) => t.run())` makes `t` a `Tool` because `tools` is a
// `Tool[]` (R-27 reads those four written forms already). The s68 diagnosis
// measured 1,455 such pairs; the annotated receivers among them are what this
// reads.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other { run(): void {} }
`;

describe('an array method callback parameter (R-26)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('callback-element');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes the element type of the receiver the annotation writes', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Tool } from './types.js';

export function fromAParameter(tools: Tool[]): void { tools.forEach((t) => t.run()); }
export function fromAReadonlyParameter(tools: readonly Tool[]): void { tools.some((t) => t.run() !== undefined); }
export function fromAnArrayOfName(tools: Array<Tool>): void { tools.every((t) => t.run() !== undefined); }
export function fromAReadonlyArrayOfName(tools: ReadonlyArray<Tool>): void { tools.find((t) => t.run() !== undefined); }
export function aSingleParameter(tools: Tool[]): void { tools.map((t) => t.run()); }
export function aFunctionExpression(tools: Tool[]): void { tools.filter(function (t) { return t.run() !== undefined; }); }

export class Holder {
  tools: Tool[] = [];
  each(): void { this.tools.forEach((t) => t.run()); }
}

export class WithProperty {
  constructor(private readonly tools: Tool[]) {}
  each(): void { this.tools.forEach((t) => t.run()); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:Holder.each -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:WithProperty.each -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aFunctionExpression -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aSingleParameter -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:fromAParameter -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:fromAReadonlyArrayOfName -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:fromAReadonlyParameter -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:fromAnArrayOfName -> src/types.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the element is not the callback’s first argument, or the method gives another type', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Other, Tool } from './types.js';

// reduce's first parameter is the accumulator, and a different type may be passed.
export function anAccumulator(tools: Tool[]): void { tools.reduce((acc) => acc.run(), 0); }
// Only the callback's first parameter is one element of the receiver.
export function anIndex(tools: Tool[]): void { tools.forEach((t, i) => i.run()); }
// A local of the same name is not the parameter the annotation types.
export function aShadowingLocal(tools: Tool[]): void { { const tools = [{ run(): void {} }]; tools.forEach((t) => t.run()); } }
// A Set is not an array: its callback's first parameter is the value, which no
// annotation here writes.
export function aSet(tools: Set<Tool>): void { tools.forEach((t) => t.run()); }
// A parameter with an annotation of its own keeps it.
export function itsOwnType(tools: Tool[]): void { tools.forEach((t: Other) => t.run()); }
// The class's own method is the declaration the call reaches.
class Bag { forEach(cb: (x: Other) => void): void { cb({ run(): void {} }); } }
export function aClassesOwnMethod(b: Bag): void { b.forEach((x) => x.run()); }
// A primitive element names no class.
export function aPrimitive(names: string[]): void { names.forEach((n) => n.trim()); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:aClassesOwnMethod -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:aClassesOwnMethod -> src/use.ts:Bag.forEach',
        'POTENTIAL_CALL src/use.ts:itsOwnType -> src/types.ts:Other.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });
});
