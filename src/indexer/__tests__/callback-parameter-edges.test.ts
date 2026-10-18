import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// R-25 (L7-D). A callback parameter with no annotation takes its type from the
// declaration of the function it is passed to: `withTool(t, (x) => x.run())`
// makes `x` a `Tool` because `withTool` writes `done: (t: Tool) => void`. The
// s68 diagnosis measured 439 D pairs with no edge in mast, plus 161 mixed.
//
// Read here is the declaration in the same file. Another file's parameter list
// is not in the AST the extractor has, and no edge is stored for it rather
// than one guessed from a name.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other { run(): void {} }
export class Holder { tool!: Tool; }
`;

describe('a callback parameter (R-25)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('callback-parameter');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes the type the declaration writes for the argument it is passed as', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Holder, Other, Tool } from './types.js';

function withTool(tool: Tool, done: (t: Tool) => void): void { done(tool); }
function withTwo(n: number, done: (t: Tool, h: Holder) => void): void { done(n, undefined as never); }
const withConst = (tool: Tool, done: (t: Tool) => void): void => { done(tool); };

export class Runner {
  runAll(cb: (t: Tool) => void): void { cb(); }
  use(): void { this.runAll((t) => t.run()); }
}

interface Runnable { each(cb: (t: Tool) => void): void }
export function throughAnInterface(r: Runnable): void { r.each((t) => t.run()); }

export function aFunctionCall(): void { withTool(new Tool(), (t) => t.run()); }
export function aSecondParameter(): void { withTwo(1, (t) => t.run()); }
export function aConstCall(): void { withConst(new Tool(), (t) => t.run()); }
export function twoParameters(): void { withTwo(1, (t, h) => { t.run(); h.tool.run(); }); }
export function aFunctionExpression(t: Tool): void { withTool(t, function (x) { x.run(); }); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:Runner.use -> src/use.ts:Runner.runAll',
        'POTENTIAL_CALL src/use.ts:Runner.use -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aConstCall -> src/use.ts:withConst',
        'POTENTIAL_CALL src/use.ts:aConstCall -> src/types.ts:Tool',
        'POTENTIAL_CALL src/use.ts:aConstCall -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aFunctionCall -> src/use.ts:withTool',
        'POTENTIAL_CALL src/use.ts:aFunctionCall -> src/types.ts:Tool',
        'POTENTIAL_CALL src/use.ts:aFunctionCall -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aFunctionExpression -> src/use.ts:withTool',
        'POTENTIAL_CALL src/use.ts:aFunctionExpression -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aSecondParameter -> src/use.ts:withTwo',
        'POTENTIAL_CALL src/use.ts:aSecondParameter -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:throughAnInterface -> src/use.ts:Runnable.each',
        'POTENTIAL_CALL src/use.ts:throughAnInterface -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:twoParameters -> src/use.ts:withTwo',
        'POTENTIAL_CALL src/use.ts:twoParameters -> src/types.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the declaration says nothing, another file says it, or the call says its own', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/other.ts': `import type { Tool } from './types.js';
export function importedWith(tool: Tool, done: (t: Tool) => void): void { done(tool); }
`,
      'src/use.ts': `import type { Other, Tool } from './types.js';
import { importedWith } from './other.js';

class T { run(): void {} }
function generic<T>(t: T, done: (t: T) => void): void { done(t); }
function atAPositionOfItsOwn(tool: Tool, done: (t: Tool) => void): void { done(tool); }
function unioned(done: ((t: Tool) => void) | undefined): void { done?.(new Tool()); }
function twoCallbacks(a: (t: Tool) => void, b: (t: Other) => void): void { a(); b(); }

export function aGenericParameter(t: unknown): void { generic(t, (x) => x.run()); }
export function imported(): void { importedWith(new Tool(), (t) => t.run()); }
export function passedToTheWrongParameter(): void { atAPositionOfItsOwn((t) => t.run(), new Tool()); }
export function aUnionAnnotation(): void { unioned((t) => t.run()); }
export function annotatedWins(): void { twoCallbacks((t) => t.run(), (t: Other) => t.run()); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:aGenericParameter -> src/use.ts:generic',
        'POTENTIAL_CALL src/use.ts:annotatedWins -> src/use.ts:twoCallbacks',
        'POTENTIAL_CALL src/use.ts:annotatedWins -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:annotatedWins -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aUnionAnnotation -> src/use.ts:unioned',
        'POTENTIAL_CALL src/use.ts:imported -> src/other.ts:importedWith',
        'POTENTIAL_CALL src/use.ts:imported -> src/types.ts:Tool',
        'POTENTIAL_CALL src/use.ts:passedToTheWrongParameter -> src/use.ts:atAPositionOfItsOwn',
        'POTENTIAL_CALL src/use.ts:passedToTheWrongParameter -> src/types.ts:Tool',
        'POTENTIAL_CALL src/use.ts:unioned -> src/types.ts:Tool',
      ],
      ['POTENTIAL_CALL'],
    );
  });
});
