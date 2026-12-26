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
// O (L7-O), the second half: a parameter whose object shape is written as an
// intersection, a union every member agrees on, or a named type.
//
//   function configure(opts: IAction2Options & { run: (t: Tool) => void })
//   configure({ run: (t) => t.run() })
//
// The s68 split measured 162 of O's 218 pairs with such a parameter: 101 a
// named type in another file, 49 a same-file intersection, 12 other compound
// forms, 1 a union.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other { run(): void {} }
`;

describe('an object literal argument whose parameter is named or compound (O)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('callback-literal-compound');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads an interface, an alias, an intersection and an agreed union in the same file', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Tool } from './types.js';

interface Options { onReady: (t: Tool) => void; }
type OptionsAlias = { onReady: (t: Tool) => void };
function viaInterface(opts: Options): void { void opts; }
function viaAlias(opts: OptionsAlias): void { void opts; }
function viaIntersection(opts: { count: number } & { onReady: (t: Tool) => void }): void { void opts; }
function viaUnion(opts: { onReady: (t: Tool) => void } | { onReady: (t: Tool) => void; x: number }): void { void opts; }

export function anInterface(): void { viaInterface({ onReady: (t) => t.run() }); }
export function anAlias(): void { viaAlias({ onReady: (t) => t.run() }); }
export function anIntersection(): void { viaIntersection({ count: 1, onReady: (t) => t.run() }); }
export function anAgreedUnion(): void { viaUnion({ onReady: (t) => t.run() }); }

// Not every member declares the property, so it is not guaranteed.
function viaPartial(opts: { count: number } | { onReady: (t: Tool) => void }): void { void opts; }
export function aPartialUnion(): void { viaPartial({ onReady: (t) => t.run() }); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:anAgreedUnion -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:anAgreedUnion -> src/use.ts:viaUnion',
        'POTENTIAL_CALL src/use.ts:anAlias -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:anAlias -> src/use.ts:viaAlias',
        'POTENTIAL_CALL src/use.ts:anInterface -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:anInterface -> src/use.ts:viaInterface',
        'POTENTIAL_CALL src/use.ts:anIntersection -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:anIntersection -> src/use.ts:viaIntersection',
        'POTENTIAL_CALL src/use.ts:aPartialUnion -> src/use.ts:viaPartial',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads a named and a compound parameter declared in another file', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      // The property's type is written here, so `run` is resolved in this file.
      'src/third.ts': `import type { Tool } from './types.js';
export interface ImportedOptions { onReady: (t: Tool) => void; }
`,
      'src/service.ts': `import type { Tool } from './types.js';
export interface RemoteOptions { onReady: (t: Tool) => void; }
export function configured(opts: RemoteOptions): void { void opts; }
export function configuredInline(opts: { onReady: (t: Tool) => void }): void { void opts; }
export function configuredThrough(opts: { count: number } & { onReady: (t: Tool) => void }): void { void opts; }
`,
      // This file does not import `Tool`: the listener's type comes from third.ts.
      'src/service2.ts': `import type { ImportedOptions } from './third.js';
export function configuredImported(opts: ImportedOptions): void { void opts; }
`,
      'src/use.ts': `import type { RemoteOptions } from './service.js';
import type { ImportedOptions } from './third.js';
import {
  configured,
  configuredInline,
  configuredThrough,
} from './service.js';
import { configuredImported } from './service2.js';

export function aNamed(options: RemoteOptions): void { configured(options); }
export function anInline(): void { configuredInline({ onReady: (t) => t.run() }); }
export function anIntersection(): void { configuredThrough({ count: 1, onReady: (t) => t.run() }); }
export function anImported(): void { configuredImported({ onReady: (t) => t.run() }); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:aNamed -> src/service.ts:configured',
        'POTENTIAL_CALL src/use.ts:anImported -> src/service2.ts:configuredImported',
        'POTENTIAL_CALL src/use.ts:anImported -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:anInline -> src/service.ts:configuredInline',
        'POTENTIAL_CALL src/use.ts:anInline -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:anIntersection -> src/service.ts:configuredThrough',
        'POTENTIAL_CALL src/use.ts:anIntersection -> src/types.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('is placed again when the named type changes in a third file', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/third.ts': `import type { Tool } from './types.js';
export interface ImportedOptions { onReady: (t: Tool) => void; }
`,
      'src/service.ts': `import type { ImportedOptions } from './third.js';
export function configured(opts: ImportedOptions): void { void opts; }
`,
      'src/use.ts': `import { configured } from './service.js';
export function anImported(): void { configured({ onReady: (t) => t.run() }); }
`,
    });
    await indexFull(dir);

    editFile(
      dir,
      'src/third.ts',
      `import type { Other } from './types.js';
export interface ImportedOptions { onReady: (t: Other) => void; }
`,
    );
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });
});
