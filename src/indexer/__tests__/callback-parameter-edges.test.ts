import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runIndex } from '../index.js';
import {
  configFor,
  dumpGraph,
  dumpStoredRows,
  editFile,
  expectEdges,
  expectGraphEqualsFullIndex,
  indexFull,
  indexIncremental,
  makeProject,
  writeFiles,
} from './graph-fixture.js';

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

  it('stores no edge where the declaration says nothing, the call says its own, or the type is unread', async () => {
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
        'POTENTIAL_CALL src/use.ts:imported -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:passedToTheWrongParameter -> src/use.ts:atAPositionOfItsOwn',
        'POTENTIAL_CALL src/use.ts:passedToTheWrongParameter -> src/types.ts:Tool',
        'POTENTIAL_CALL src/use.ts:unioned -> src/types.ts:Tool',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // A declaration in another file is not in the tree this file's extraction
  // has. What it writes for its parameters is stored on its own row, for the
  // call in the other file to read when the edge is written (F1).
  it('stores what a declaration writes for each of its parameters', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Tool { run(): void {} }`,
      'src/api.ts': `import type { Tool } from './types.js';
export function withTool(tool: Tool, done: (t: Tool) => void): void { done(tool); }
export class Runner { runAll(cb: (t: Tool) => void): void { cb(); } }
export const withConst = (tool: Tool, done: (named: Tool) => void): void => { done(tool); };
`,
    });
    const config = configFor(dir);
    await runIndex(config, { incremental: false });

    const symbols = (await dumpStoredRows(config)).symbols;
    const fieldsOf = (name: string): string => symbols.find((line) => line.includes(` src/api.ts:${name} `)) ?? '';

    expect(fieldsOf('withTool')).toContain('fields {"params":[{"name":"tool","type":"Tool"},{"name":"done","type":null,"callback":["Tool"]}]}');
    expect(fieldsOf('Runner.runAll')).toContain('fields {"params":[{"name":"cb","type":null,"callback":["Tool"]}]}');
    expect(fieldsOf('withConst')).toContain('fields {"params":[{"name":"tool","type":"Tool"},{"name":"done","type":null,"callback":["Tool"]}]}');
  });

  // The declaration is another file's. Extraction has no store, so the call is
  // written as a record that names the declaration and the positions, and the
  // edge is placed from the `params` that declaration's row stores (R-25).
  it('reads the type from a declaration in another file', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/api.ts': `import type { Tool } from './types.js';
export function withTool(tool: Tool, done: (t: Tool) => void): void { done(tool); }
export class Runner {
  runAll(cb: (t: Tool) => void): void { cb(); }
  static each(cb: (t: Tool) => void): void { cb(); }
}
export interface Runnable { each(cb: (t: Tool) => void): void }
`,
      'src/use.ts': `import { Tool } from './types.js';
import { Runner, withTool } from './api.js';
import type { Runnable } from './api.js';
export function importedCall(): void { withTool(new Tool(), (t) => t.run()); }
export function importedMethod(r: Runner): void { r.runAll((t) => t.run()); }
export function importedStatic(): void { Runner.each((t) => t.run()); }
export function importedInterface(r: Runnable): void { r.each((t) => t.run()); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:importedCall -> src/api.ts:withTool',
        'POTENTIAL_CALL src/use.ts:importedCall -> src/types.ts:Tool',
        'POTENTIAL_CALL src/use.ts:importedCall -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:importedInterface -> src/api.ts:Runnable.each',
        'POTENTIAL_CALL src/use.ts:importedInterface -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:importedMethod -> src/api.ts:Runner.runAll',
        'POTENTIAL_CALL src/use.ts:importedMethod -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:importedStatic -> src/api.ts:Runner.each',
        'POTENTIAL_CALL src/use.ts:importedStatic -> src/types.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // Found by re-indexing vscode after D314–D320: a callback deferred to another
  // file is re-walked on its own, and the functions it is written inside must
  // stay in scope. `progress` is a parameter of `report`, not of the deferred
  // `status` arrow; losing it dropped a call that agreed on the s64 card.
  it('keeps the parameters of the function a deferred callback is written in', async () => {
    writeFiles(dir, {
      'src/service.ts': `export interface Progress { report(message: string): void; }
export interface Options { progress: Progress; }
export function subscribe(listener: (status: string) => void): void { void listener; }
`,
      'src/use.ts': `import type { Options, Progress } from './service.js';
import { subscribe } from './service.js';

export function initialize(): void {
  const report = (progress: Progress) => {
    subscribe((status) => { progress.report(status); });
  };
  report({ report: () => {} });
}

// A destructured parameter's member is read through the scope's own parameter
// list; seeding it as a bare null name would hide it.
export function withOptions({ progress }: Options): void {
  subscribe((status) => { progress.report(status); });
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:initialize -> src/service.ts:Progress.report',
        'POTENTIAL_CALL src/use.ts:initialize -> src/service.ts:subscribe',
        'POTENTIAL_CALL src/use.ts:withOptions -> src/service.ts:Progress.report',
        'POTENTIAL_CALL src/use.ts:withOptions -> src/service.ts:subscribe',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // T-15 of ADR 024 (D330): a class field has no parameter list, so there was no
  // list to stop at, and the look outwards ended at the first node instead.
  it('keeps them in a scope that has no parameter list of its own', async () => {
    writeFiles(dir, {
      'src/service.ts': `export interface Progress { report(message: string): void; }
export function subscribe(listener: (status: string) => void): void { void listener; }
`,
      'src/use.ts': `import type { Progress } from './service.js';
import { subscribe } from './service.js';

export class View {
  onReady = (progress: Progress): void => {
    subscribe((status) => { progress.report(status); });
  };
}
export const show = (progress: Progress): void => {
  const later = (other: Progress): void => { subscribe((status) => { other.report(status); }); };
  later(progress);
};
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:View -> src/service.ts:Progress.report',
        'POTENTIAL_CALL src/use.ts:View -> src/service.ts:subscribe',
        'POTENTIAL_CALL src/use.ts:show -> src/service.ts:Progress.report',
        'POTENTIAL_CALL src/use.ts:show -> src/service.ts:subscribe',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // A chain from the parameter goes through what the first call returns, which
  // is another file's to say. Read as a call on the parameter's own class, it
  // was wrong on n8n: `em.createQueryBuilder().update(…)` became a call of
  // `EntityManager.update`.
  it('stores no edge for a chain that starts at a callback parameter', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Tool { make(): Tool { return new Tool(); } run(): void {} }`,
      'src/api.ts': `import type { Tool } from './types.js';
export function withTool(tool: Tool, done: (t: Tool) => void): void { done(tool); }
`,
      'src/use.ts': `import { withTool } from './api.js';
import type { Tool } from './types.js';
export function chained(t: Tool): void { withTool(t, (x) => { x.make().run(); }); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/types.ts:Tool.make -> src/types.ts:Tool',
        'POTENTIAL_CALL src/use.ts:chained -> src/api.ts:withTool',
        'POTENTIAL_CALL src/use.ts:chained -> src/types.ts:Tool.make',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // The edge is placed from another file's row, so it is out of date when that
  // file's parameter list changes. The call into that file is an edge into it,
  // which is what the repair pass finds its readers by.
  it('is placed again when the declaration it reads changes', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/api.ts': `import type { Tool } from './types.js';
export function withTool(tool: Tool, done: (t: Tool) => void): void { done(tool); }
`,
      'src/use.ts': `import { Tool } from './types.js';
import { withTool } from './api.js';
export function importedCall(): void { withTool(new Tool(), (t) => t.run()); }
`,
    });
    await indexFull(dir);
    expect((await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] })).edges).toContain(
      'POTENTIAL_CALL src/use.ts:importedCall -> src/types.ts:Tool.run',
    );

    editFile(dir, 'src/api.ts', `import type { Other } from './types.js';
export function withTool(tool: Other, done: (t: Other) => void): void { done(tool); }
`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });
});
