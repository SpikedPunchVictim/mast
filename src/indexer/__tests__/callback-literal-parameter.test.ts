import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// O (L7-O). A function written as a property of an argument object literal
// takes what the declaration writes for that property's parameter:
//
//   function configure(opts: { onReady: (t: Tool) => void }): void {}
//   configure({ onReady: (t) => t.run() });
//
// The type literal is the only place the property's name and type are written.
// The s68 diagnosis measured 218 such pairs.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other { run(): void {} }
`;

describe('an object literal argument (O)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('callback-literal');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes the parameter type the declaration writes for the property', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Other, Tool } from './types.js';

function configure(opts: { onReady: (t: Tool) => void }): void { void opts; }
function optional(opts: { onReady?: (t: Tool) => void }): void { void opts; }
function twoProperties(opts: { count: number; onReady: (t: Tool) => void }): void { void opts; }

export function fromAnObjectLiteral(): void { configure({ onReady: (t) => t.run() }); }
export function anOptionalProperty(): void { optional({ onReady: (t) => t.run() }); }
export function amongOtherProperties(): void { twoProperties({ count: 1, onReady: (t) => t.run() }); }
export function aFunctionExpression(): void { configure({ onReady: function (t) { t.run(); } }); }

// Its own annotation wins over the property's declaration.
export function anAnnotation(): void { configure({ onReady: (t: Other) => t.run() }); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:aFunctionExpression -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aFunctionExpression -> src/use.ts:configure',
        'POTENTIAL_CALL src/use.ts:amongOtherProperties -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:amongOtherProperties -> src/use.ts:twoProperties',
        'POTENTIAL_CALL src/use.ts:anAnnotation -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:anAnnotation -> src/use.ts:configure',
        'POTENTIAL_CALL src/use.ts:anOptionalProperty -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:anOptionalProperty -> src/use.ts:optional',
        'POTENTIAL_CALL src/use.ts:fromAnObjectLiteral -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:fromAnObjectLiteral -> src/use.ts:configure',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the property names no class, is not written, or is not a function', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Tool } from './types.js';

// The property writes a parameter this resolver places no class on.
function counted(opts: { onReady: (n: number) => void }): void { void opts; }
export function aNonClassParameter(): void { counted({ onReady: (n) => n.toFixed() }); }

// A named type is read since D320 (see callback-literal-compound.test.ts);
// a member written as a *method signature* is not, because only a function-type
// annotation is read.
interface Methods { onReady(t: Tool): void; }
function viaMethod(opts: Methods): void { void opts; }
export function aMethodSignature(): void { viaMethod({ onReady: (t) => t.run() }); }

// A value that is a name, not a function written in place.
const handler = (): void => {};
function configure(opts: { onReady: (t: Tool) => void }): void { void opts; }
export function aNamedValue(): void { configure({ onReady: handler }); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:aNamedValue -> src/use.ts:configure',
        'POTENTIAL_CALL src/use.ts:aNonClassParameter -> src/use.ts:counted',
        'POTENTIAL_CALL src/use.ts:aMethodSignature -> src/use.ts:viaMethod',
      ],
      ['POTENTIAL_CALL'],
    );
  });
});
