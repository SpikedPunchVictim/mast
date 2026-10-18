import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../../graph/db.js';
import { queryBarrelExports, querySymbolByName } from '../../graph/queries.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  configFor,
  editFile,
  expectEdges,
  expectGraphEqualsFullIndex,
  expectStoredEdges,
  indexFull,
  indexIncremental,
  makeProject,
  writeFiles,
} from './graph-fixture.js';

// ---------------------------------------------------------------------------
// T15 — every re-export shape, on a full index, against edges written by hand
// (adr/proposals/incremental-graph-correctness).
//
// A consumer imports a class, an interface and a function through an entry
// file, then extends, implements and calls them, and calls a method of the
// class. The four edges must reach the declaring file whatever sits between. A comparison against a full index
// cannot check this: the full index is the thing under test.
//
// File names are chosen so every file sorts after the files it re-exports
// from. Walk order is T4's subject (D083); here the layout is the favourable
// one, so a red row is the resolver, not the order.
//
// Each shape also runs beside a decoy file that declares the same three names
// and is imported by nothing. Structural edges that resolve by bare name
// (D085) land on the decoy; with it present the row passes only when the edge
// followed the import.
// ---------------------------------------------------------------------------

const LEAF_SRC = `export class Base { hello(): void {} }
export interface Shape { area(): number }
export function make(): void {}
`;

const DECOY_SRC = `class Base { other(): void {} }
interface Shape { other(): number }
function make(): void {}
export const decoy = [Base, make] as const;
export type DecoyShape = Shape;
`;

function consumerSrc(entry: string): string {
  return `import { Base, Shape, make } from '${entry}';
export class Child extends Base implements Shape {
  area(): number { return 1; }
}
export function go(): void { make(); }
export function greet(b: Base): void { b.hello(); }
export function viaChild(c: Child): void { c.hello(); }
`;
}

const NAMED = (from: string): string => `export { Base, Shape, make } from '${from}';\n`;
const STAR = (from: string): string => `export * from '${from}';\n`;
const IMPORT_THEN_EXPORT = (from: string): string =>
  `import { Base, make } from '${from}';\nimport type { Shape } from '${from}';\nexport { Base, make };\nexport type { Shape };\n`;

interface Shape {
  readonly name: string;
  /** Path of the file that declares the three names. */
  readonly leaf: string;
  /** Specifier the consumer imports from, relative to `src/z-consumer.ts`. */
  readonly entry: string;
  /** Files between the leaf and the consumer. */
  readonly between: Readonly<Record<string, string>>;
}

const SHAPES: readonly Shape[] = [
  { name: 'a direct import', leaf: 'src/a-leaf.ts', entry: './a-leaf.js', between: {} },
  {
    name: 'a named re-export',
    leaf: 'src/a-leaf.ts',
    entry: './b1.js',
    between: { 'src/b1.ts': NAMED('./a-leaf.js') },
  },
  {
    name: 'export *',
    leaf: 'src/a-leaf.ts',
    entry: './b1.js',
    between: { 'src/b1.ts': STAR('./a-leaf.js') },
  },
  {
    name: 'a named re-export behind a star (D086)',
    leaf: 'src/a-leaf.ts',
    entry: './b2.js',
    between: { 'src/b1.ts': NAMED('./a-leaf.js'), 'src/b2.ts': STAR('./b1.js') },
  },
  {
    name: 'a star behind a named re-export',
    leaf: 'src/a-leaf.ts',
    entry: './b2.js',
    between: { 'src/b1.ts': STAR('./a-leaf.js'), 'src/b2.ts': NAMED('./b1.js') },
  },
  {
    name: 'three named re-exports deep',
    leaf: 'src/a-leaf.ts',
    entry: './b3.js',
    between: {
      'src/b1.ts': NAMED('./a-leaf.js'),
      'src/b2.ts': NAMED('./b1.js'),
      'src/b3.ts': NAMED('./b2.js'),
    },
  },
  {
    name: 'three stars deep',
    leaf: 'src/a-leaf.ts',
    entry: './b3.js',
    between: {
      'src/b1.ts': STAR('./a-leaf.js'),
      'src/b2.ts': STAR('./b1.js'),
      'src/b3.ts': STAR('./b2.js'),
    },
  },
  {
    name: 'star, named, star',
    leaf: 'src/a-leaf.ts',
    entry: './b3.js',
    between: {
      'src/b1.ts': STAR('./a-leaf.js'),
      'src/b2.ts': NAMED('./b1.js'),
      'src/b3.ts': STAR('./b2.js'),
    },
  },
  {
    name: 'named, star, named',
    leaf: 'src/a-leaf.ts',
    entry: './b3.js',
    between: {
      'src/b1.ts': NAMED('./a-leaf.js'),
      'src/b2.ts': STAR('./b1.js'),
      'src/b3.ts': NAMED('./b2.js'),
    },
  },
  {
    name: 'export type { X } from, beside a value re-export',
    leaf: 'src/a-leaf.ts',
    entry: './b1.js',
    between: {
      'src/b1.ts': `export type { Shape } from './a-leaf.js';\nexport { Base, make } from './a-leaf.js';\n`,
    },
  },
  {
    // n8n's `packages/workflow/src`: `index.ts` stars `errors/index.ts`, which
    // re-exports each error class by name from its own file.
    name: 'a package entry point that stars a directory index of named re-exports',
    leaf: 'src/pkg/errors/base/user.error.ts',
    entry: './pkg/index.js',
    between: {
      'src/pkg/errors/index.ts': NAMED('./base/user.error.js'),
      'src/pkg/index.ts': STAR('./errors/index.js'),
    },
  },
  // D108: the file between imports the names and exports them in a clause of
  // its own, with no `from`. n8n's `@n8n/agents` passes types through so.
  {
    name: 'an import, then an export clause with no from',
    leaf: 'src/a-leaf.ts',
    entry: './b1.js',
    between: { 'src/b1.ts': IMPORT_THEN_EXPORT('./a-leaf.js') },
  },
  {
    name: 'an import, then an export clause, behind a named re-export',
    leaf: 'src/a-leaf.ts',
    entry: './b2.js',
    between: { 'src/b1.ts': IMPORT_THEN_EXPORT('./a-leaf.js'), 'src/b2.ts': NAMED('./b1.js') },
  },
  {
    name: 'an import, then an export clause, behind a star',
    leaf: 'src/a-leaf.ts',
    entry: './b2.js',
    between: { 'src/b1.ts': IMPORT_THEN_EXPORT('./a-leaf.js'), 'src/b2.ts': STAR('./b1.js') },
  },
  {
    name: 'an import under one name, exported under the declared one',
    leaf: 'src/a-leaf.ts',
    entry: './b1.js',
    between: {
      'src/b1.ts': `import { Base as B0, make as m0 } from './a-leaf.js';
import type { Shape as S0 } from './a-leaf.js';
export { B0 as Base, m0 as make };
export type { S0 as Shape };
`,
    },
  },
];

describe.each([
  { variant: 'alone', decoy: false },
  { variant: 'beside a file declaring the same names', decoy: true },
])('edges through a re-export, $variant', ({ decoy }) => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('reexport-shapes');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(SHAPES)('reach the declaring file through $name', async (shape) => {
    writeFiles(dir, {
      [shape.leaf]: LEAF_SRC,
      ...shape.between,
      'src/z-consumer.ts': consumerSrc(shape.entry),
      // `0-` sorts first, so the decoy's rows are the first with these names.
      ...(decoy ? { 'src/0-decoy.ts': DECOY_SRC } : {}),
    });

    await expectEdges(dir, [
      `EXTENDS src/z-consumer.ts:Child -> ${shape.leaf}:Base`,
      `IMPLEMENTS src/z-consumer.ts:Child -> ${shape.leaf}:Shape`,
      `POTENTIAL_CALL src/z-consumer.ts:go -> ${shape.leaf}:make`,
      // A method is exported by nothing; it is reached through its class.
      `POTENTIAL_CALL src/z-consumer.ts:greet -> ${shape.leaf}:Base.hello`,
      // And inherited by a class whose parent is behind the same chain.
      `POTENTIAL_CALL src/z-consumer.ts:viaChild -> ${shape.leaf}:Base.hello`,
    ]);
  });
});

// ---------------------------------------------------------------------------
// A re-export that renames (D105). The consumer knows the class by the name
// the index file gives it; its members are stored under the name the class was
// declared with. n8n's `export { Column as DslColumn }` put `new DslColumn()`
// on the class though it declares a constructor, and gave `c.build()` no edge.
// ---------------------------------------------------------------------------

describe('edges through a re-export that renames', () => {
  let dir: string;

  const COLUMN_SRC = `export class Column {
  constructor(readonly name: string) {}
  build(): string { return this.name; }
  static of(name: string): Column { return new Column(name); }
}
export function fail(): never { throw new Error('x'); }
`;
  const CONSUMER_SRC = `import { DslColumn, raise } from './b-index.js';
export function make(): unknown { return new DslColumn('a'); }
export function use(c: DslColumn): string { return c.build(); }
export function viaStatic(): unknown { return DslColumn.of('a'); }
export function stop(): void { raise(); }
`;
  const EXPECTED = [
    'POTENTIAL_CALL src/z-consumer.ts:make -> src/a-column.ts:Column.constructor',
    'POTENTIAL_CALL src/z-consumer.ts:stop -> src/a-column.ts:fail',
    'POTENTIAL_CALL src/z-consumer.ts:use -> src/a-column.ts:Column.build',
    'POTENTIAL_CALL src/z-consumer.ts:viaStatic -> src/a-column.ts:Column.of',
    'POTENTIAL_CALL src/a-column.ts:Column.of -> src/a-column.ts:Column.constructor',
  ];
  const RENAME = (from: string): string => `export { Column as DslColumn, fail as raise } from '${from}';\n`;

  beforeEach(() => {
    dir = makeProject('reexport-rename');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reach the members of the class under its declared name', async () => {
    writeFiles(dir, {
      'src/a-column.ts': COLUMN_SRC,
      'src/b-index.ts': RENAME('./a-column.js'),
      'src/z-consumer.ts': CONSUMER_SRC,
    });

    await expectEdges(dir, EXPECTED);
  });

  it('reach them when the renaming file sits behind a star', async () => {
    writeFiles(dir, {
      'src/a-column.ts': COLUMN_SRC,
      'src/b-0.ts': RENAME('./a-column.js'),
      'src/b-index.ts': `export * from './b-0.js';\n`,
      'src/z-consumer.ts': CONSUMER_SRC,
    });

    await expectEdges(dir, EXPECTED);
  });
});

// ---------------------------------------------------------------------------
// D096. `export * as ns from './a'` exports one name, `ns`. What `a` declares
// is reachable as `ns.fn` and not as `fn`, so the line is no `export *`.
// ---------------------------------------------------------------------------
describe('a star re-export under a namespace name', () => {
  let dir: string;

  const FN = (value: number): string => `export function fn(): number { return ${String(value)}; }\n`;
  const CONSUMER_SRC = `import { fn } from './barrel.js';\nexport function use(): number { return fn(); }\n`;

  beforeEach(() => {
    dir = makeProject('reexport-namespace-star');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('does not export the names behind it', async () => {
    writeFiles(dir, {
      'src/a.ts': FN(1),
      'src/barrel.ts': `export * as ns from './a.js';\n`,
      'src/zc.ts': CONSUMER_SRC,
    });

    await expectEdges(dir, []);
  });

  it('leaves a name to the plain star beside it', async () => {
    writeFiles(dir, {
      'src/a.ts': FN(1),
      'src/b.ts': FN(2),
      'src/barrel.ts': `export * as ns from './a.js';\nexport * from './b.js';\n`,
      'src/zc.ts': CONSUMER_SRC,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/zc.ts:use -> src/b.ts:fn']);
  });
});

// ---------------------------------------------------------------------------
// D108, on the incremental path. The file between holds no `from`; what ties it
// to the leaf is its import. An edit to the leaf, and to the file between, has
// to leave the graph a full index would build.
// ---------------------------------------------------------------------------
describe('an import that is then exported, after an edit', () => {
  let dir: string;
  const FILES = {
    'src/a-leaf.ts': LEAF_SRC,
    'src/b1.ts': IMPORT_THEN_EXPORT('./a-leaf.js'),
    'src/z-consumer.ts': consumerSrc('./b1.js'),
  };

  beforeEach(() => {
    dir = makeProject('reexport-import-then-export');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('loses the edge to a function the leaf no longer declares, and gets it back', async () => {
    writeFiles(dir, FILES);
    await indexFull(dir);

    editFile(dir, 'src/a-leaf.ts', LEAF_SRC.replace('export function make(): void {}\n', ''));
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);

    editFile(dir, 'src/a-leaf.ts', LEAF_SRC);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    await expectStoredEdges(dir, [
      'EXTENDS src/z-consumer.ts:Child -> src/a-leaf.ts:Base',
      'IMPLEMENTS src/z-consumer.ts:Child -> src/a-leaf.ts:Shape',
      'POTENTIAL_CALL src/z-consumer.ts:go -> src/a-leaf.ts:make',
      'POTENTIAL_CALL src/z-consumer.ts:greet -> src/a-leaf.ts:Base.hello',
      'POTENTIAL_CALL src/z-consumer.ts:viaChild -> src/a-leaf.ts:Base.hello',
    ]);
  });

  it('follows the file between when it stops exporting a name, and when it starts again', async () => {
    writeFiles(dir, FILES);
    await indexFull(dir);

    editFile(dir, 'src/b1.ts', FILES['src/b1.ts'].replace('export { Base, make };', 'export { Base };'));
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);

    editFile(dir, 'src/b1.ts', FILES['src/b1.ts']);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });
});

// ---------------------------------------------------------------------------
// D120 — a declaration the imported file does not export is not what the
// import names, whatever it is called.
// ---------------------------------------------------------------------------

const REAL_SRC = `export function helper(): number { return 1; }
export class Client { send(): void {} }
`;
const USER_SRC = `import { helper, Client } from './m-barrel.js';
export function use(c: Client): void { helper(); c.send(); }
`;

describe('a private declaration with the name of an import', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('private-name');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('in a barrel is passed over for the declaration its `export *` supplies', async () => {
    writeFiles(dir, {
      'src/a-real.ts': REAL_SRC,
      'src/m-barrel.ts': `function helper(): number { return 2; }\nclass Client { send(): void { helper(); } }\nvoid Client;\nexport * from './a-real.js';\n`,
      'src/z-user.ts': USER_SRC,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/m-barrel.ts:Client.send -> src/m-barrel.ts:helper',
      'POTENTIAL_CALL src/z-user.ts:use -> src/a-real.ts:Client.send',
      'POTENTIAL_CALL src/z-user.ts:use -> src/a-real.ts:helper',
    ]);
  });

  it('behind an `export *` is passed over for an exported one behind another', async () => {
    writeFiles(dir, {
      'src/a-private.ts': `function helper(): number { return 2; }\nexport function other(): number { return helper(); }\n`,
      'src/b-real.ts': REAL_SRC,
      'src/m-barrel.ts': `export * from './a-private.js';\nexport * from './b-real.js';\n`,
      'src/z-user.ts': USER_SRC,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/a-private.ts:other -> src/a-private.ts:helper',
      'POTENTIAL_CALL src/z-user.ts:use -> src/b-real.ts:Client.send',
      'POTENTIAL_CALL src/z-user.ts:use -> src/b-real.ts:helper',
    ]);
  });

  it('gets no edge when nothing exports the name', async () => {
    writeFiles(dir, {
      'src/m-barrel.ts': `function helper(): number { return 2; }\nclass Client { send(): void { helper(); } }\nvoid Client;\n`,
      'src/z-user.ts': USER_SRC,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/m-barrel.ts:Client.send -> src/m-barrel.ts:helper']);
  });
});

// ---------------------------------------------------------------------------
// A call through a namespace import reaches the file the import names, or the
// file behind its re-exports, and not another file that declares the name
// (adr/proposals/checker-widening, s10).
// ---------------------------------------------------------------------------

describe('a default export behind a star re-export', () => {
  let dir: string;
  beforeEach(() => {
    dir = makeProject('default-behind-star');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // `export *` passes on every export but the default one, so the name the
  // function was declared with is not a name of the barrel (D164).
  it('is not reached by the name it was declared with when another file exports that name', async () => {
    writeFiles(dir, {
      'src/a-default.ts': `export default function dz(): void {}\n`,
      'src/b-named.ts': `export function dz(): void {}\n`,
      'src/c-barrel.ts': `${STAR('./a-default.js')}${STAR('./b-named.js')}`,
      'src/z-consumer.ts': `import { dz } from './c-barrel.js';\nexport function go(): void { dz(); }\n`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/z-consumer.ts:go -> src/b-named.ts:dz']);
  });

  // The same in the file the import names: its own default export is not its
  // export of that name, and a star beside it supplies one (D167).
  it('is not reached by its declared name in its own file when a star there supplies that name', async () => {
    writeFiles(dir, {
      'src/a-impl.ts': `export function dz(): void {}\n`,
      'src/b-both.ts': `export default function dz(): void {}\n${STAR('./a-impl.js')}`,
      'src/z-consumer.ts': `import { dz } from './b-both.js';\nexport function go(): void { dz(); }\n`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/z-consumer.ts:go -> src/a-impl.ts:dz']);
  });
});

describe('calls through a namespace import', () => {
  let dir: string;

  const LEAF = `export function append(): void {}
export class Widget { constructor(readonly id: string) {} }
export class Plain {}
export const later = (): void => {};
`;
  const DECOY = `export function append(): void {}
export class Widget { constructor(readonly id: string) {} }
`;
  const consumer = (entry: string): string => `import * as dom from '${entry}';
export function go(): void { dom.append(); dom.later(); }
export function make(): unknown { return [new dom.Widget('a'), new dom.Plain()]; }
`;
  const EXPECTED = [
    'POTENTIAL_CALL src/z-consumer.ts:go -> src/b-dom.ts:append',
    'POTENTIAL_CALL src/z-consumer.ts:go -> src/b-dom.ts:later',
    'POTENTIAL_CALL src/z-consumer.ts:make -> src/b-dom.ts:Plain',
    'POTENTIAL_CALL src/z-consumer.ts:make -> src/b-dom.ts:Widget.constructor',
  ];

  beforeEach(() => {
    dir = makeProject('namespace-import');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reach the file the import names', async () => {
    writeFiles(dir, { 'src/a-decoy.ts': DECOY, 'src/b-dom.ts': LEAF, 'src/z-consumer.ts': consumer('./b-dom.js') });

    await expectEdges(dir, EXPECTED);
  });

  it('reach the file behind a star re-export', async () => {
    writeFiles(dir, {
      'src/a-decoy.ts': DECOY,
      'src/b-dom.ts': LEAF,
      'src/c-barrel.ts': STAR('./b-dom.js'),
      'src/z-consumer.ts': consumer('./c-barrel.js'),
    });

    await expectEdges(dir, EXPECTED);
  });

  it('are the same after the imported file is edited as after a full index', async () => {
    writeFiles(dir, { 'src/a-decoy.ts': DECOY, 'src/b-dom.ts': LEAF, 'src/z-consumer.ts': consumer('./b-dom.js') });
    await indexFull(dir);

    editFile(dir, 'src/b-dom.ts', LEAF.replace('export function append', 'export function renamed'));
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    await expectStoredEdges(dir, EXPECTED.filter((edge) => !edge.endsWith(':append')));
  });

  // An import row for a namespace lists no name, so an incremental run cannot
  // find its file by the names that changed. Each of these left the stored
  // graph unlike a full index (review of the rule, 2026-10-10).
  it('follow a named re-export that is pointed at another file', async () => {
    writeFiles(dir, {
      'src/b-dom.ts': LEAF,
      'src/b-other.ts': LEAF,
      'src/c-barrel.ts': `export { append, later, Widget, Plain } from './b-dom.js';\n`,
      'src/z-consumer.ts': consumer('./c-barrel.js'),
    });
    await indexFull(dir);

    editFile(dir, 'src/c-barrel.ts', `export { append, later, Widget, Plain } from './b-other.js';\n`);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    await expectStoredEdges(dir, EXPECTED.map((edge) => edge.replace('src/b-dom.ts', 'src/b-other.ts')));
  });

  it('go to a name the imported file gains over the one behind its star', async () => {
    writeFiles(dir, {
      'src/b-dom.ts': LEAF,
      'src/c-barrel.ts': STAR('./b-dom.js'),
      'src/z-consumer.ts': consumer('./c-barrel.js'),
    });
    await indexFull(dir);

    editFile(dir, 'src/c-barrel.ts', `${STAR('./b-dom.js')}export function append(): void {}\n`);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    await expectStoredEdges(dir, EXPECTED.map((edge) => edge.replace('src/b-dom.ts:append', 'src/c-barrel.ts:append')));
  });

  it('appear when the imported file gains the name', async () => {
    writeFiles(dir, { 'src/b-dom.ts': `export const unrelated = 1;\n`, 'src/z-consumer.ts': consumer('./b-dom.js') });
    await indexFull(dir);

    editFile(dir, 'src/b-dom.ts', LEAF);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    await expectStoredEdges(dir, EXPECTED);
  });

  const NAMED = `export { append, later, Widget, Plain } from './b-dom.js';\n`;
  const EDITS: readonly { name: string; before: Readonly<Record<string, string>>; edit: { path: string; content: string } }[] = [
    {
      name: 'the file two stars away gains the name',
      before: { 'src/a-leaf.ts': `export const unrelated = 1;\n`, 'src/b-dom.ts': STAR('./a-leaf.js'), 'src/c-barrel.ts': STAR('./b-dom.js') },
      edit: { path: 'src/a-leaf.ts', content: LEAF },
    },
    {
      name: 'the imported file gains a star',
      before: { 'src/b-dom.ts': LEAF, 'src/c-barrel.ts': `export const unrelated = 1;\n` },
      edit: { path: 'src/c-barrel.ts', content: STAR('./b-dom.js') },
    },
    {
      name: 'the imported file gains a named re-export',
      before: { 'src/b-dom.ts': LEAF, 'src/c-barrel.ts': `export const unrelated = 1;\n` },
      edit: { path: 'src/c-barrel.ts', content: NAMED },
    },
    {
      name: 'the file behind a named re-export gains the name',
      before: { 'src/b-dom.ts': `export const unrelated = 1;\n`, 'src/c-barrel.ts': NAMED },
      edit: { path: 'src/b-dom.ts', content: LEAF },
    },
    {
      name: 'a declaration the imported file had gains its export keyword',
      before: { 'src/c-barrel.ts': LEAF.replaceAll('export ', '') },
      edit: { path: 'src/c-barrel.ts', content: LEAF },
    },
    {
      name: 'the imported file gains a default export of the same name',
      before: { 'src/c-barrel.ts': `export const unrelated = 1;\n` },
      edit: { path: 'src/c-barrel.ts', content: `export default function append(): void {}\n` },
    },
  ];
  it.each(EDITS)('are the same as after a full index when $name', async ({ before, edit }) => {
    writeFiles(dir, { ...before, 'src/z-consumer.ts': consumer('./c-barrel.js') });
    await indexFull(dir);

    editFile(dir, edit.path, edit.content);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });

  // The row of `import d, * as dom` lists `default`, so it is known for a
  // namespace import by the local name it keeps, not by listing nothing (D166).
  it('are the same as after a full index when the import has a default beside the namespace', async () => {
    writeFiles(dir, {
      'src/b-dom.ts': `export default 1;\n`,
      'src/z-consumer.ts': `import main, * as dom from './b-dom.js';\nexport function go(): void { dom.append(); void main; }\n`,
    });
    await indexFull(dir);

    editFile(dir, 'src/b-dom.ts', `export default 1;\nexport function append(): void {}\n`);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    await expectStoredEdges(dir, ['POTENTIAL_CALL src/z-consumer.ts:go -> src/b-dom.ts:append']);
  });

  it('store nothing for a module that is not an indexed file', async () => {
    writeFiles(dir, { 'src/a-decoy.ts': DECOY, 'src/z-consumer.ts': consumer('some-package') });

    await expectEdges(dir, []);
  });
});

// `import { dom } from './index'; dom.append()` where `index` exports all of a
// module under the name `dom`. The import row of the exporting file says so
// (`exported_as`); nothing else is taken for it.
describe('calls through a namespace another file exports', () => {
  let dir: string;

  const LEAF = `export function append(): void {}\nexport const later = (): void => {};\n`;
  const DECOY = `export function append(): void {}\nexport const later = (): void => {};\n`;
  const IMPORT_THEN_EXPORT = `import * as dom from './b-dom.js';\nexport { dom };\n`;
  const EXPORT_FROM = `export * as dom from './b-dom.js';\n`;
  const CONSUMER = `import { dom } from './c-index.js';\nexport function go(): void { dom.append(); dom.later(); }\n`;
  const EXPECTED = [
    'POTENTIAL_CALL src/z-consumer.ts:go -> src/b-dom.ts:append',
    'POTENTIAL_CALL src/z-consumer.ts:go -> src/b-dom.ts:later',
  ];

  beforeEach(() => {
    dir = makeProject('namespace-export');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    { form: 'an import that is then exported', index: IMPORT_THEN_EXPORT },
    { form: 'export * as', index: EXPORT_FROM },
    { form: 'an import exported under another name', index: `import * as inner from './b-dom.js';\nexport { inner as dom };\n` },
    { form: 'export * as with comments in it', index: `export * /* all */ as /* named */ dom from './b-dom.js';\n` },
  ])('reach the module behind $form', async ({ index }) => {
    writeFiles(dir, { 'src/a-decoy.ts': DECOY, 'src/b-dom.ts': LEAF, 'src/c-index.ts': index, 'src/z-consumer.ts': CONSUMER });

    await expectEdges(dir, EXPECTED);
  });

  it('reach a name the module gets from a star re-export', async () => {
    writeFiles(dir, {
      'src/a-leaf.ts': LEAF,
      'src/b-dom.ts': STAR('./a-leaf.js'),
      'src/c-index.ts': EXPORT_FROM,
      'src/z-consumer.ts': CONSUMER,
    });

    await expectEdges(dir, EXPECTED.map((edge) => edge.replace('src/b-dom.ts', 'src/a-leaf.ts')));
  });

  // The name is stored without its quotes, as an import of it is (D139).
  it('reach the module behind a namespace exported under a string name', async () => {
    writeFiles(dir, {
      'src/b-dom.ts': LEAF,
      'src/c-index.ts': `export * as "the dom" from './b-dom.js';\n`,
      'src/z-consumer.ts': `import { "the dom" as dom } from './c-index.js';\nexport function go(): void { dom.append(); dom.later(); }\n`,
    });

    await expectEdges(dir, EXPECTED);
  });

  it('reach the module behind a namespace exported as the default', async () => {
    writeFiles(dir, {
      'src/a-decoy.ts': DECOY,
      'src/b-dom.ts': LEAF,
      'src/c-index.ts': `import * as inner from './b-dom.js';\nexport { inner as default };\n`,
      'src/z-consumer.ts': `import dom from './c-index.js';\nexport function go(): void { dom.append(); dom.later(); }\n`,
    });

    await expectEdges(dir, EXPECTED);
  });

  // Not read yet, and pinned so that the spec's list of what is not read stays true.
  it('store nothing for a class of the namespace that is constructed', async () => {
    writeFiles(dir, {
      'src/b-dom.ts': `export class Widget {}\n`,
      'src/c-index.ts': `export * as dom from './b-dom.js';\n`,
      'src/z-consumer.ts': `import { dom } from './c-index.js';\nexport function go(): unknown { return new dom.Widget(); }\n`,
    });

    await expectEdges(dir, []);
  });

  it('store nothing for a static method of a class of the namespace', async () => {
    writeFiles(dir, {
      'src/b-dom.ts': `export class Widget { static create(): void {} }\n`,
      'src/c-index.ts': `export * as dom from './b-dom.js';\n`,
      'src/z-consumer.ts': `import { dom } from './c-index.js';\nexport function go(): void { dom.Widget.create(); }\n`,
    });

    await expectEdges(dir, []);
  });

  it('follow the consumer\'s own name for the import', async () => {
    writeFiles(dir, {
      'src/b-dom.ts': LEAF,
      'src/c-index.ts': EXPORT_FROM,
      'src/z-consumer.ts': `import { dom as d } from './c-index.js';\nexport function go(): void { d.append(); d.later(); }\n`,
    });

    await expectEdges(dir, EXPECTED);
  });

  // Each of these compiles, and in each `dom` of the index file is not the
  // namespace import the file also holds. An attempt that looked for a
  // namespace import of the name, with no record that it is exported, put the
  // edge in `a-unrelated.ts` (review of that attempt, 2026-10-10).
  const NOT_THE_NAMESPACE: readonly { name: string; files: Readonly<Record<string, string>> }[] = [
    {
      name: 'a private namespace import of the name beside a star that supplies it',
      files: {
        'src/a-unrelated.ts': DECOY,
        'src/b-ns.ts': `export const dom = { append(): void {}, later(): void {} };\n`,
        'src/c-index.ts': `import * as dom from './a-unrelated.js';\nexport * from './b-ns.js';\nvoid dom;\n`,
      },
    },
    {
      name: 'a private namespace import and another export under the name',
      files: {
        'src/a-unrelated.ts': DECOY,
        'src/c-index.ts': `import * as inner from './a-unrelated.js';\nconst other = { append(): void {}, later(): void {} };\nexport { other as dom };\nvoid inner;\n`,
      },
    },
    {
      name: 'a namespace import that is exported under another name only',
      files: {
        'src/a-unrelated.ts': DECOY,
        'src/b-ns.ts': `export const dom = { append(): void {}, later(): void {} };\n`,
        'src/c-index.ts': `import * as dom from './a-unrelated.js';\nexport { dom as unrelated };\nexport * from './b-ns.js';\n`,
      },
    },
    // A namespace exported as a type only cannot be called through.
    {
      name: 'a namespace import exported with export type',
      files: { 'src/b-dom.ts': LEAF, 'src/c-index.ts': `import * as dom from './b-dom.js';\nexport type { dom };\n` },
    },
    {
      name: 'a namespace import exported with a type specifier',
      files: { 'src/b-dom.ts': LEAF, 'src/c-index.ts': `import * as dom from './b-dom.js';\nexport { type dom };\n` },
    },
    {
      name: 'a type-only namespace import that is exported',
      files: { 'src/b-dom.ts': LEAF, 'src/c-index.ts': `import type * as dom from './b-dom.js';\nexport { dom };\n` },
    },
    // `export { dom } from` exports the other module's `dom`, not the import.
    {
      name: 'a namespace import beside a re-export of the name from another module',
      files: {
        'src/a-unrelated.ts': DECOY,
        'src/b-ns.ts': `export const dom = { append(): void {}, later(): void {} };\n`,
        'src/c-index.ts': `import * as dom from './a-unrelated.js';\nexport { dom } from './b-ns.js';\n`,
      },
    },
    {
      name: 'export type * as',
      files: { 'src/b-dom.ts': LEAF, 'src/c-index.ts': `export type * as dom from './b-dom.js';\n` },
    },
  ];
  it.each(NOT_THE_NAMESPACE)('store nothing for $name', async ({ files }) => {
    writeFiles(dir, { ...files, 'src/z-consumer.ts': CONSUMER });

    await expectEdges(dir, []);
  });

  it('leave a method called on a value of a type with the namespace\'s name to the type', async () => {
    writeFiles(dir, {
      'src/b-dom.ts': LEAF,
      'src/c-index.ts': `${EXPORT_FROM}export interface dom { append(): void }\n`,
      'src/z-consumer.ts': `import { dom } from './c-index.js';\nexport function go(d: dom): void { d.append(); }\n`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/z-consumer.ts:go -> src/c-index.ts:dom.append']);
  });

  it('store nothing when the module is not an indexed file', async () => {
    writeFiles(dir, { 'src/a-decoy.ts': DECOY, 'src/c-index.ts': `export * as dom from 'some-package';\n`, 'src/z-consumer.ts': CONSUMER });

    await expectEdges(dir, []);
  });

  const EDITS: readonly { name: string; before: Readonly<Record<string, string>>; edit: { path: string; content: string }; after: readonly string[] }[] = [
    {
      name: 'the module gains the names',
      before: { 'src/b-dom.ts': `export const unrelated = 1;\n`, 'src/c-index.ts': IMPORT_THEN_EXPORT },
      edit: { path: 'src/b-dom.ts', content: LEAF },
      after: EXPECTED,
    },
    {
      name: 'the module behind export * as gains the names',
      before: { 'src/b-dom.ts': `export const unrelated = 1;\n`, 'src/c-index.ts': EXPORT_FROM },
      edit: { path: 'src/b-dom.ts', content: LEAF },
      after: EXPECTED,
    },
    {
      name: 'the module loses a name',
      before: { 'src/b-dom.ts': LEAF, 'src/c-index.ts': EXPORT_FROM },
      edit: { path: 'src/b-dom.ts', content: `export function append(): void {}\n` },
      after: EXPECTED.slice(0, 1),
    },
    {
      name: 'a file behind the module\'s star gains the names',
      before: { 'src/a-leaf.ts': `export const unrelated = 1;\n`, 'src/b-dom.ts': STAR('./a-leaf.js'), 'src/c-index.ts': IMPORT_THEN_EXPORT },
      edit: { path: 'src/a-leaf.ts', content: LEAF },
      after: EXPECTED.map((edge) => edge.replace('src/b-dom.ts', 'src/a-leaf.ts')),
    },
    {
      name: 'the index file starts to export the namespace it imports',
      before: { 'src/b-dom.ts': LEAF, 'src/c-index.ts': `import * as dom from './b-dom.js';\nvoid dom;\n` },
      edit: { path: 'src/c-index.ts', content: IMPORT_THEN_EXPORT },
      after: EXPECTED,
    },
    {
      name: 'the index file stops exporting the namespace',
      before: { 'src/b-dom.ts': LEAF, 'src/c-index.ts': IMPORT_THEN_EXPORT },
      edit: { path: 'src/c-index.ts', content: `import * as dom from './b-dom.js';\nvoid dom;\n` },
      after: [],
    },
    // `export { dom as other }` is in no chunk, so only the import row differs.
    {
      name: 'the index file exports the namespace under the name, having exported it under another',
      before: { 'src/b-dom.ts': LEAF, 'src/c-index.ts': `import * as dom from './b-dom.js';\nexport { dom as other };\n` },
      edit: { path: 'src/c-index.ts', content: IMPORT_THEN_EXPORT },
      after: EXPECTED,
    },
    {
      name: 'the index file exports the namespace under another name instead',
      before: { 'src/b-dom.ts': LEAF, 'src/c-index.ts': IMPORT_THEN_EXPORT },
      edit: { path: 'src/c-index.ts', content: `import * as dom from './b-dom.js';\nexport { dom as other };\n` },
      after: [],
    },
    {
      name: 'the module is created later and holds only a star re-export',
      before: { 'src/a-leaf.ts': LEAF, 'src/c-index.ts': EXPORT_FROM },
      edit: { path: 'src/b-dom.ts', content: STAR('./a-leaf.js') },
      after: EXPECTED.map((edge) => edge.replace('src/b-dom.ts', 'src/a-leaf.ts')),
    },
    {
      name: 'the index file points the namespace at another module',
      before: { 'src/b-dom.ts': LEAF, 'src/b-other.ts': LEAF, 'src/c-index.ts': EXPORT_FROM },
      edit: { path: 'src/c-index.ts', content: `export * as dom from './b-other.js';\n` },
      after: EXPECTED.map((edge) => edge.replace('src/b-dom.ts', 'src/b-other.ts')),
    },
    {
      name: 'the module is created after the index file',
      before: { 'src/c-index.ts': EXPORT_FROM },
      edit: { path: 'src/b-dom.ts', content: LEAF },
      after: EXPECTED,
    },
    {
      name: 'the module behind an import that is then exported is created later',
      before: { 'src/c-index.ts': IMPORT_THEN_EXPORT },
      edit: { path: 'src/b-dom.ts', content: LEAF },
      after: EXPECTED,
    },
  ];
  it.each(EDITS)('are the same as after a full index when $name', async ({ before, edit, after }) => {
    writeFiles(dir, { ...before, 'src/z-consumer.ts': CONSUMER });
    await indexFull(dir);

    editFile(dir, edit.path, edit.content);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    await expectStoredEdges(dir, after);
  });

  it('are gone, as after a full index, when the module is deleted', async () => {
    writeFiles(dir, { 'src/b-dom.ts': LEAF, 'src/c-index.ts': EXPORT_FROM, 'src/z-consumer.ts': CONSUMER });
    await indexFull(dir);

    rmSync(join(dir, 'src/b-dom.ts'));
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    await expectStoredEdges(dir, []);
  });
});

// ---------------------------------------------------------------------------
// D242 — a file behind a star that exports a name itself shadows the same name
// further down its own stars, as TypeScript resolves it. The deeper file sorts
// first here, so a path order over the whole star closure picks it.
// ---------------------------------------------------------------------------

describe('a name a file behind a star exports itself', () => {
  let dir: string;
  beforeEach(() => {
    dir = makeProject('star-shadow');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is its own declaration, not the one further down its stars', async () => {
    writeFiles(dir, {
      'src/a-deep.ts': REAL_SRC,
      'src/m-mid.ts': `${STAR('./a-deep.js')}export function helper(): number { return 2; }\nexport class Client { send(): void {} }\n`,
      'src/n-top.ts': STAR('./m-mid.js'),
      'src/z-user.ts': USER_SRC.replace('./m-barrel.js', './n-top.js'),
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/z-user.ts:use -> src/m-mid.ts:Client.send',
      'POTENTIAL_CALL src/z-user.ts:use -> src/m-mid.ts:helper',
    ]);
  });

  it('is its own named re-export, not the declaration further down its stars', async () => {
    writeFiles(dir, {
      'src/a-deep.ts': REAL_SRC,
      'src/b-other.ts': REAL_SRC,
      'src/m-mid.ts': `${STAR('./a-deep.js')}export { helper, Client } from './b-other.js';\n`,
      'src/n-top.ts': STAR('./m-mid.js'),
      'src/z-user.ts': USER_SRC.replace('./m-barrel.js', './n-top.js'),
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/z-user.ts:use -> src/b-other.ts:Client.send',
      'POTENTIAL_CALL src/z-user.ts:use -> src/b-other.ts:helper',
    ]);
  });

  it('moves to the file between when that file gains the name, as after a full index', async () => {
    writeFiles(dir, {
      'src/a-deep.ts': REAL_SRC,
      'src/m-mid.ts': STAR('./a-deep.js'),
      'src/n-top.ts': STAR('./m-mid.js'),
      'src/z-user.ts': USER_SRC.replace('./m-barrel.js', './n-top.js'),
    });
    await indexFull(dir);

    editFile(dir, 'src/m-mid.ts', `${STAR('./a-deep.js')}export function helper(): number { return 2; }\nexport class Client { send(): void {} }\n`);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });
});

// ---------------------------------------------------------------------------
// D253 — the other arm of D242. A name the stars export with no row of its own
// (`export const helper = mk()`) blanks the name behind the stars (D189), and
// that check walked the whole closure without a depth, so a rowless export
// *deeper* than the file that declares the name blanked the declaration in
// front of it. The deeper file sorts first here, so a closure-wide check fires.
// ---------------------------------------------------------------------------

/** A name a file exports with no symbol row: a constant whose maker says nothing about its type. */
const ROWLESS_SRC = `function mk(): number { return 0; }
export const helper = mk();
export const Client = mk();
`;

describe('a name the stars export with no row of its own', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('star-rowless');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('does not blank a nearer file that declares the name', async () => {
    writeFiles(dir, {
      'src/a-deep.ts': ROWLESS_SRC,
      'src/m-mid.ts': `${STAR('./a-deep.js')}export function helper(): number { return 2; }\nexport class Client { send(): void {} }\n`,
      'src/n-top.ts': STAR('./m-mid.js'),
      'src/z-user.ts': USER_SRC.replace('./m-barrel.js', './n-top.js'),
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/z-user.ts:use -> src/m-mid.ts:Client.send',
      'POTENTIAL_CALL src/z-user.ts:use -> src/m-mid.ts:helper',
    ]);
  });

  // The D189 case this must not lose: with nothing between, the rowless export
  // is what the name means, and there is no row to point an edge at.
  it('still blanks a name no nearer file declares', async () => {
    writeFiles(dir, {
      'src/a-deep.ts': ROWLESS_SRC,
      'src/n-top.ts': STAR('./a-deep.js'),
      'src/z-user.ts': USER_SRC.replace('./m-barrel.js', './n-top.js'),
    });

    await expectEdges(dir, []);
  });

  it('still blanks a name a file at the same distance exports with no row', async () => {
    writeFiles(dir, {
      'src/a-deep.ts': ROWLESS_SRC,
      'src/m-mid.ts': `${STAR('./a-deep.js')}export function helper(): number { return 2; }\nexport class Client { send(): void {} }\n`,
      'src/n-top.ts': `${STAR('./m-mid.js')}${STAR('./b-other.js')}`,
      'src/b-other.ts': ROWLESS_SRC,
      'src/z-user.ts': USER_SRC.replace('./m-barrel.js', './n-top.js'),
    });

    await expectEdges(dir, []);
  });
});

// ---------------------------------------------------------------------------
// D254 — the same rule in the read tools. `queryBarrelExports` lists every file
// that transitively stars the declaring file without asking whether a file
// between declares the name, so a barrel that shadows the name is reported as
// needing an update it does not need, and the files behind it inherit the
// claim.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// D268 — the same rule, reached through the walk's other caller.
// `constantOfTheName` flattens the star closure and reads every file behind the
// stars at once, so a constant further down counts against the one the nearest
// file exports, and the name resolves to nothing at all.
// ---------------------------------------------------------------------------

describe('a constant a nearer star file shadows', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('constant-shadow');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A class, and a constant of it the maker does say the type of. */
  const DEEP = 'export class Tool { run(): void {} }\nexport const holder = new Tool();\n';
  const MID = `${STAR('./a-deep.js')}export class Other { run(): void {} }\nexport const holder = new Other();\n`;
  const USER = `import { holder } from './n-top.js';\nexport function use(): void { holder.run(); }\n`;

  it('takes the constant the nearest file exports, not nothing', async () => {
    writeFiles(dir, {
      'src/a-deep.ts': DEEP,
      'src/m-mid.ts': MID,
      'src/n-top.ts': STAR('./m-mid.js'),
      'src/z-user.ts': USER,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/z-user.ts:use -> src/m-mid.ts:Other.run']);
  });

  // The control: with nothing between, the deeper constant is what the name
  // means, and it resolves as it always has.
  it('still takes a constant with nothing between it and the import', async () => {
    writeFiles(dir, {
      'src/a-deep.ts': DEEP,
      'src/n-top.ts': STAR('./a-deep.js'),
      'src/z-user.ts': USER,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/z-user.ts:use -> src/a-deep.ts:Tool.run']);
  });

  // The walk's other arm: a constant the maker says nothing about, so its type
  // comes from the declaration's annotation (`constantTypeOf`) rather than from
  // the maker (`constantOfTheName`).
  it('takes the type the nearest annotation gives, not nothing', async () => {
    const annotated = (type: string) =>
      `function pick(): ${type} { return new ${type}(); }\nexport const holder: ${type} = pick();\n`;
    writeFiles(dir, {
      'src/a-deep.ts': `export class Tool { run(): void {} }\n${annotated('Tool')}`,
      'src/m-mid.ts': `${STAR('./a-deep.js')}export class Other { run(): void {} }\n${annotated('Other')}`,
      'src/n-top.ts': STAR('./m-mid.js'),
      'src/z-user.ts': USER,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/a-deep.ts:pick -> src/a-deep.ts:Tool',
      'POTENTIAL_CALL src/m-mid.ts:pick -> src/m-mid.ts:Other',
      'POTENTIAL_CALL src/z-user.ts:use -> src/m-mid.ts:Other.run',
    ]);
  });
});

// D296. Shadowing is per file, not a depth in the star closure. Two barrels
// branched from one module each supply the name at a different depth, and the
// deeper one is not behind the shallower one — nothing shadows it. The importer
// sees two exports of one name, which is a duplicate export, and no single
// constant answers it; the depth comparison picked the shallower branch's
// constant and pointed the edge at it.
describe('a constant two branches supply at different depths', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('constant-sibling-branches');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('resolves to nothing, because neither branch shadows the other (D296)', async () => {
    writeFiles(dir, {
      'src/x-deep.ts': 'export class Tool { run(): void {} }\nexport const holder = new Tool();\n',
      'src/b-one.ts': STAR('./x-deep.js'),
      'src/b-two.ts': 'export class Other { run(): void {} }\nexport const holder = new Other();\n',
      'src/m-top.ts': `${STAR('./b-one.js')}${STAR('./b-two.js')}`,
      'src/z-user.ts': "import { holder } from './m-top.js';\nexport function use(): void { holder.run(); }\n",
    });

    await expectEdges(dir, []);
  });
});

describe('a star barrel that shadows the name it stars', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('barrel-shadow');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** The `Client` rows of the given file, and the id of the one a rename would move. */
  const clientOf = async (database: ReturnType<typeof openDatabase>, path: string) => {
    const rows = (await querySymbolByName(database, 'Client')).filter((r) => r.file_path === path);
    return { ids: rows.map((r) => r.id), fileId: rows[0]?.file_id ?? -1 };
  };

  it('is not listed, and nothing behind it is either', async () => {
    writeFiles(dir, {
      'src/a-deep.ts': 'export class Client { send(): void {} }\n',
      'src/m-mid.ts': `${STAR('./a-deep.js')}export class Client { other(): void {} }\n`,
      'src/n-top.ts': STAR('./m-mid.js'),
    });
    await indexFull(dir);
    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      const { ids, fileId } = await clientOf(db, 'src/a-deep.ts');
      const barrels = await queryBarrelExports(db, ids, 'Client', fileId);

      expect(barrels).toEqual([]);
    } finally {
      await db.destroy();
    }
  });

  it('leaves a chain that does not shadow the name alone', async () => {
    writeFiles(dir, {
      'src/c-leaf.ts': 'export class Client { send(): void {} }\n',
      'src/d-star.ts': STAR('./c-leaf.js'),
      'src/e-star.ts': STAR('./d-star.js'),
    });
    await indexFull(dir);
    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      const { ids, fileId } = await clientOf(db, 'src/c-leaf.ts');
      const barrels = await queryBarrelExports(db, ids, 'Client', fileId);

      expect(barrels.map((b) => `${b.file_path} ${b.via}`)).toEqual([
        'src/d-star.ts star',
        'src/e-star.ts star',
      ]);
    } finally {
      await db.destroy();
    }
  });

  // D295. `export *` never passes a default export on, so a file whose only export
  // of the name is a default does not shadow what its star brings: `import { Client }`
  // from it still reaches the declaration, and every barrel behind it does too.
  // `exportsTheNameItself` counted the default row as a shadow and cut the chain.
  it('does not stop at a file whose only export of the name is a default (D295)', async () => {
    writeFiles(dir, {
      'src/l-leaf.ts': 'export class Client { send(): void {} }\n',
      'src/m-default.ts': `${STAR('./l-leaf.js')}export default class Client { own(): void {} }\n`,
      'src/n-top.ts': STAR('./m-default.js'),
    });
    await indexFull(dir);
    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      const { ids, fileId } = await clientOf(db, 'src/l-leaf.ts');
      const barrels = await queryBarrelExports(db, ids, 'Client', fileId);

      expect(barrels.map((b) => `${b.file_path} ${b.via}`)).toEqual([
        'src/m-default.ts star',
        'src/n-top.ts star',
      ]);
    } finally {
      await db.destroy();
    }
  });

  it('stops at a file that re-exports the name by name, not only at a declaration', async () => {
    writeFiles(dir, {
      'src/h-leaf.ts': 'export class Client { send(): void {} }\n',
      'src/i-other.ts': 'export class Client { other(): void {} }\n',
      'src/j-named.ts': `${STAR('./h-leaf.js')}export { Client } from './i-other.js';\n`,
      'src/k-top.ts': STAR('./j-named.js'),
    });
    await indexFull(dir);
    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      const { ids, fileId } = await clientOf(db, 'src/h-leaf.ts');
      const barrels = await queryBarrelExports(db, ids, 'Client', fileId);

      expect(barrels).toEqual([]);
    } finally {
      await db.destroy();
    }
  });
});
