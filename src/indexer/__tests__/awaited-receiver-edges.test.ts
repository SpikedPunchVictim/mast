import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { editFile, expectEdges, expectGraphEqualsFullIndex, expectStoredEdges, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// `(await x).m()` where nothing is chained in front of `x` (D185, D222). The
// extractor reads the `await` away before it knows any type, so whether `m` is
// the method of what `x` is declared as, or of what its `then` passes on, is
// settled when the edge is stored, by the type of the receiver.
// ---------------------------------------------------------------------------

const TOOL = `export class Tool { run(): void {} }\n`;
const TYPES = `import type { Tool } from './tool.js';
import { Missing } from 'not-installed';
export class Thenable { then(_: (t: Tool) => void): void {} run(): void {} }
export class Below extends Thenable {}
export class Lost extends Missing { run(): void {} }
export interface Deferred extends Promise<Tool> { run(): void }
export class Plain { run(): void {} }
export class Under extends Plain {}
`;

describe('a method called on an awaited receiver with no chain in front of it', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('awaited-receiver-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores no edge when the receiver\'s type, or a type above it, has a `then`, or has a parent with no row', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/types.ts': TYPES,
      'src/use.ts': `import { Below, Deferred, Lost, Thenable } from './types.js';
export async function direct(x: Thenable): Promise<void> { (await x).run(); }
export async function below(x: Below): Promise<void> { (await x).run(); }
export async function lost(x: Lost): Promise<void> { (await x).run(); }
export async function deferred(x: Deferred): Promise<void> { (await x).run(); }
export async function constructed(): Promise<void> { const t = new Thenable(); (await t).run(); }
export class Holder {
  private field!: Thenable;
  private made = new Thenable();
  async viaField(): Promise<void> { (await this.field).run(); }
  async viaMade(): Promise<void> { (await this.made).run(); }
}
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/use.ts:constructed -> src/types.ts:Thenable', 'POTENTIAL_CALL src/use.ts:Holder -> src/types.ts:Thenable'],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores the edge when the receiver\'s type has no `then` anywhere above it', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/types.ts': TYPES,
      'src/use.ts': `import { Plain, Under } from './types.js';
export async function direct(x: Plain): Promise<void> { (await x).run(); }
export async function below(x: Under): Promise<void> { (await x).run(); }
export async function constructed(): Promise<void> { const t = new Plain(); (await t).run(); }
export class Holder {
  private field!: Plain;
  async viaField(): Promise<void> { (await this.field).run(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:below -> src/types.ts:Plain.run',
        'POTENTIAL_CALL src/use.ts:constructed -> src/types.ts:Plain',
        'POTENTIAL_CALL src/use.ts:constructed -> src/types.ts:Plain.run',
        'POTENTIAL_CALL src/use.ts:direct -> src/types.ts:Plain.run',
        'POTENTIAL_CALL src/use.ts:Holder.viaField -> src/types.ts:Plain.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge for a field set from a call of a method of the class, whose type has a `then` (D222)', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/types.ts': TYPES,
      'src/box.ts': `import { Plain, Thenable } from './types.js';
export class Box {
  private readonly f = this.make();
  private readonly p = this.plain();
  make(): Thenable { return new Thenable(); }
  plain(): Plain { return new Plain(); }
  async go(): Promise<void> { (await this.f).run(); }
  async fine(): Promise<void> { (await this.p).run(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/box.ts:Box -> src/box.ts:Box.make',
        'POTENTIAL_CALL src/box.ts:Box -> src/box.ts:Box.plain',
        'POTENTIAL_CALL src/box.ts:Box.fine -> src/types.ts:Plain.run',
        'POTENTIAL_CALL src/box.ts:Box.make -> src/types.ts:Thenable',
        'POTENTIAL_CALL src/box.ts:Box.plain -> src/types.ts:Plain',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it.each([
    { name: 'a `then` is added to the class of the receiver', after: 'then(): void {} run(): void {}', edges: [] },
    { name: 'the class of the receiver comes to extend a class with a `then`', after: 'run(): void {}', parent: ' extends Base', edges: [] },
    { name: 'a `then` is removed from the class of the receiver', before: 'then(): void {} run(): void {}', after: 'run(): void {}', edges: ['-> src/types.ts:Plain.run'] },
  ])('follows the receiver\'s type in an incremental run when $name', async ({ after, parent, before, edges }) => {
    const types = (members: string, extending = ''): string => `export class Base { then(): void {} }\nexport class Plain${extending} { ${members} }\n`;
    writeFiles(dir, {
      'src/types.ts': types(before ?? 'run(): void {}'),
      'src/use.ts': `import type { Plain } from './types.js';\nexport async function direct(x: Plain): Promise<void> { (await x).run(); }\n`,
    });
    await indexIncremental(dir);

    editFile(dir, 'src/types.ts', types(after, parent));
    await indexIncremental(dir);

    await expectStoredEdges(dir, edges.map((edge) => `POTENTIAL_CALL src/use.ts:direct ${edge}`), ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });
});
