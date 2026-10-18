import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on `new X()` where it is written, with no name in between:
// `new Tool('a').build()`. The receiver is an instance of `X`, as it is for
// `const t = new Tool('a'); t.build()` (168 lacking call pairs on n8n, s25).
// ---------------------------------------------------------------------------

const TOOL = `export class Base { describe(): string { return ''; } }
export class Tool extends Base {
  constructor(readonly name: string) { super(); }
  build(): Tool { return this; }
  static make(): Tool { return new Tool('m'); }
}
`;

describe('a method called on `new X()` directly', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('new-receiver-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('goes to the method of the class constructed, its own or one it inherits', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/use.ts': `import { Tool } from './tool.js';
import { Tool as Renamed } from './tool.js';
class Local { run(): void {} }
export function imported(): void { new Tool('a').build(); }
export function inherited(): void { new Tool('a').describe(); }
export function parenthesized(): void { (new Tool('a')).build(); }
export function renamed(): void { new Renamed('a').build(); }
export function sameFile(): void { new Local().run(); }
export async function awaited(): Promise<void> { await new Tool('a').build(); }
`,
    });

    await expectEdges(dir, [
      // Each `new` is itself an edge, to the constructor or to a class with none.
      'POTENTIAL_CALL src/tool.ts:Tool.make -> src/tool.ts:Tool.constructor',
      'POTENTIAL_CALL src/use.ts:awaited -> src/tool.ts:Tool.build',
      'POTENTIAL_CALL src/use.ts:awaited -> src/tool.ts:Tool.constructor',
      'POTENTIAL_CALL src/use.ts:imported -> src/tool.ts:Tool.build',
      'POTENTIAL_CALL src/use.ts:imported -> src/tool.ts:Tool.constructor',
      'POTENTIAL_CALL src/use.ts:inherited -> src/tool.ts:Base.describe',
      'POTENTIAL_CALL src/use.ts:inherited -> src/tool.ts:Tool.constructor',
      'POTENTIAL_CALL src/use.ts:parenthesized -> src/tool.ts:Tool.build',
      'POTENTIAL_CALL src/use.ts:parenthesized -> src/tool.ts:Tool.constructor',
      'POTENTIAL_CALL src/use.ts:renamed -> src/tool.ts:Tool.build',
      'POTENTIAL_CALL src/use.ts:renamed -> src/tool.ts:Tool.constructor',
      'POTENTIAL_CALL src/use.ts:sameFile -> src/use.ts:Local',
      'POTENTIAL_CALL src/use.ts:sameFile -> src/use.ts:Local.run',
    ], ['POTENTIAL_CALL']);
  });

  it('stores no edge when the name constructed is not a class the file can place, or the method is not an instance method', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/use.ts': `import { Tool } from './tool.js';
import * as ns from './tool.js';
export function throughNamespace(): void { new ns.Tool('a').build(); }
export function parameter(Tool: new (n: string) => { build(): void }): void { new Tool('a').build(); }
export function local(): void { const Tool = class { build(): void {} }; new Tool().build(); }
// Does not compile: make is static. The edge to it would be the wrong side's.
export function staticOne(): void { new Tool('a').make(); }
export function secondLink(): void { new Tool('a').build().build(); }
export function unknownName(): void { new Missing().build(); }
declare const Missing: new () => { build(): void };
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/tool.ts:Tool.make -> src/tool.ts:Tool.constructor',
      // The first `.build()` of the two; what it returns is not read.
      'POTENTIAL_CALL src/use.ts:secondLink -> src/tool.ts:Tool.build',
      'POTENTIAL_CALL src/use.ts:secondLink -> src/tool.ts:Tool.constructor',
      'POTENTIAL_CALL src/use.ts:staticOne -> src/tool.ts:Tool.constructor',
      'POTENTIAL_CALL src/use.ts:throughNamespace -> src/tool.ts:Tool.build',
      'POTENTIAL_CALL src/use.ts:throughNamespace -> src/tool.ts:Tool.constructor',
    ], ['POTENTIAL_CALL']);
  });
  it('reads `for (var X of …)` as a declaration of the whole function, as `var` is', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/use.ts': `import { Tool } from './tool.js';
export class Other { build(): void {} }
export function direct(): void { for (var Tool of [Other]) { void Tool; } const g = (): void => { new Tool().build(); }; g(); }
export function named(): void { for (var Tool of [Other]) { void Tool; } const g = (): void => { const c = new Tool(); c.build(); }; g(); }
export function forIn(o: Record<string, unknown>): void { for (var Tool in o) { void Tool; } const g = (): void => { const c = new Tool(); c.build(); }; g(); }
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/tool.ts:Tool.make -> src/tool.ts:Tool.constructor'], ['POTENTIAL_CALL']);
  });
});
