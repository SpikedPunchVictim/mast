import { rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { editFile, expectEdges, expectGraphEqualsFullIndex, expectStoredEdges, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// D186, D192 — a `declare module './x.js' { … }` block in another file adds
// members to a class or an interface of the module it names, and overloads to
// a function of it. The walks read the declarations of a name in the owner's
// own file only, so they committed to a reading the compiler does not make.
// The rule is better no edge than a wrong one: a name that a block in the
// project augments is not read from the file that declares it.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other { run(): void {} }
`;

describe('a name that a module augmentation in another file adds to', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('module-augmentation-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is not read for a method of the class by the file that declares the parent (D186)', async () => {
    writeFiles(dir, {
      'src/t.ts': TYPES,
      'src/a6.ts': `import { Tool } from './t.js';
export class Par { make(): Tool { return new Tool(); } }
export class AugSub extends Par {}
export function a6(a: AugSub): void { a.make().run(); }
`,
      'src/a6aug.ts': `import { Other } from './t.js';
declare module './a6.js' { interface AugSub { make(): Other } }
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/a6.ts:Par.make -> src/t.ts:Tool'], ['POTENTIAL_CALL']);
  });

  it('is not read for a method of an interface that gains an overload (D186)', async () => {
    writeFiles(dir, {
      'src/t.ts': TYPES,
      'src/i.ts': `import { Tool } from './t.js';
export interface Maker { make(): Tool }
export function use(m: Maker): void { m.make().run(); }
`,
      'src/iaug.ts': `import { Other } from './t.js';
declare module './i.js' { interface Maker { make(a: number): Other } }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it('is not read for the return of a function that gains an overload (D192)', async () => {
    writeFiles(dir, {
      'src/t.ts': TYPES,
      'src/makers.ts': `import { Tool } from './t.js';
export function make(a?: unknown): Tool { return new Tool(); }
`,
      'src/augment.ts': `import { Other } from './t.js';
declare module './makers.js' { function make(a: number): Other; }
`,
      'src/use.ts': `import { make } from './makers.js';
export function go(): void { make(1).run(); }
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/makers.ts:make -> src/t.ts:Tool', 'POTENTIAL_CALL src/use.ts:go -> src/makers.ts:make'], ['POTENTIAL_CALL']);
  });

  it('keeps every edge where no block augments the module, or one augments another name', async () => {
    writeFiles(dir, {
      'src/t.ts': TYPES,
      'src/a6.ts': `import { Tool } from './t.js';
export class Par { make(): Tool { return new Tool(); } }
export class AugSub extends Par {}
export function a6(a: AugSub): void { a.make().run(); }
export function make(a?: unknown): Tool { return new Tool(); }
`,
      'src/a6aug.ts': `import { Other } from './t.js';
declare module './a6.js' { interface Unrelated { make(): Other } function other(a: number): Other; }
declare module './t.js' { interface Other { extra(): void } }
`,
      'src/use.ts': `import { make } from './a6.js';
export function go(): void { make(1).run(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/a6.ts:Par.make -> src/t.ts:Tool',
        'POTENTIAL_CALL src/a6.ts:a6 -> src/a6.ts:Par.make',
        'POTENTIAL_CALL src/a6.ts:make -> src/t.ts:Tool',
        'POTENTIAL_CALL src/a6.ts:a6 -> src/t.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:go -> src/a6.ts:make',
        'POTENTIAL_CALL src/use.ts:go -> src/t.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('puts the calls right when the block that left them unplaced is edited out, and again when it is written back', async () => {
    const files = {
      'src/t.ts': TYPES,
      'src/i.ts': `import { Tool } from './t.js';
export interface Maker { make(): Tool }
`,
      'src/iaug.ts': `import { Other } from './t.js';
declare module './i.js' { interface Maker { make(a: number): Other } }
`,
      'src/use.ts': `import { Maker } from './i.js';
export function use(m: Maker): void { m.make().run(); }
`,
    };
    writeFiles(dir, files);
    // Files stamped in the second of the index run are read again by the next
    // one (see `editFile`), which would repair nothing here.
    const past = Math.floor(Date.now() / 1000) - 60;
    for (const path of Object.keys(files)) utimesSync(join(dir, path), past, past);
    await indexFull(dir);
    await expectStoredEdges(dir, [], ['POTENTIAL_CALL']);

    editFile(dir, 'src/iaug.ts', `import { Other } from './t.js';\nexport const unrelated: Other | null = null;\n`);
    await indexIncremental(dir);
    await expectStoredEdges(dir, ['POTENTIAL_CALL src/use.ts:use -> src/i.ts:Maker.make', 'POTENTIAL_CALL src/use.ts:use -> src/t.ts:Tool.run'], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);

    editFile(dir, 'src/iaug.ts', files['src/iaug.ts']);
    await indexIncremental(dir);
    await expectStoredEdges(dir, [], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });

  // D354: the block is in a file no later run reads again, so the run that adds or
  // deletes the file it names has to find it by what the block says.
  const BASE = 'export class Base { run(): void {} }\n';
  const BOX = `import { Base } from './base.js';\nexport class Box extends Base {}\n`;
  const useOf = (module: string): string => `import { Box } from '${module}';\nexport function go(b: Box): void { b.run(); }\n`;
  const augmentationOf = (module: string): string => `export {};\ndeclare module '${module}' { interface Box { run(): void } }\n`;
  const ALIASES = JSON.stringify({ compilerOptions: { paths: { '@app/*': ['./src/*'] } } });

  it.each<{ readonly name: string; readonly files: Record<string, string>; readonly add: Record<string, string>; readonly remove: readonly string[] }>([
    {
      name: 'the file it names is added',
      files: { 'src/base.ts': BASE, 'src/aug.ts': augmentationOf('./box.js'), 'src/use.ts': useOf('./box.js') },
      add: { 'src/box.ts': BOX },
      remove: [],
    },
    {
      name: 'the file it names through an alias is added',
      files: { 'tsconfig.json': ALIASES, 'src/base.ts': BASE, 'src/aug.ts': augmentationOf('@app/box'), 'src/use.ts': useOf('@app/box') },
      add: { 'src/box.ts': BOX },
      remove: [],
    },
    {
      name: 'the file it names is deleted and a folder of that name stands in',
      files: {
        'src/base.ts': BASE,
        'src/box.ts': 'export class Other {}\n',
        'src/box/index.ts': BOX.replace('./base', '../base'),
        'src/aug.ts': augmentationOf('./box'),
        'src/use.ts': useOf('./box'),
      },
      add: {},
      remove: ['src/box.ts'],
    },
    {
      name: 'one of two blocks for the same class leads to a file only now',
      files: {
        'src/base.ts': BASE,
        'src/aug.ts': `${augmentationOf('./box.js')}declare module './crate.js' { interface Box { run(): void } }\n`,
        'src/use.ts': useOf('./crate.js'),
      },
      add: { 'src/crate.ts': BOX },
      remove: [],
    },
  ])('is known for one when $name, and no longer when that is undone (D354)', async ({ files, add, remove }) => {
    writeFiles(dir, files);
    await indexFull(dir);

    writeFiles(dir, add);
    for (const path of remove) rmSync(join(dir, path));
    await indexIncremental(dir);
    await expectStoredEdges(dir, [], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);

    for (const path of Object.keys(add)) rmSync(join(dir, path));
    writeFiles(dir, Object.fromEntries(remove.map((path) => [path, files[path] ?? ''])));
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });
});
