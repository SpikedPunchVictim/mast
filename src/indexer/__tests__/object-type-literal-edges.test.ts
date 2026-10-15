import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { editFile, expectEdges, expectGraphEqualsFullIndex, expectStoredEdges, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A member read off an object type literal written in the annotation of the
// receiver itself (`o: { a: Uri }`, `private state: { a: Uri }`): `o.a.m()` is
// a call on a `Uri`, as it is through a declared interface (tracker L4,
// s52 group G07). The literal is read where it is written and nowhere else:
// nothing is stored, so what an edge depends on is the named type, which the
// graph already tracks as it does for a parameter annotated with it.
// ---------------------------------------------------------------------------

const TYPES = `export class Uri { toString(): string { return ''; } }
export class Other { toString(): string { return ''; } go(): void {} }
export class Box<T> { get(): T { throw new Error(); } }
`;

describe('a call on a member of an object type literal written in the receiver\'s annotation', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('object-type-literal-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is a call on the type the member is annotated with, for a parameter, an optional, readonly, nullable or generic member, and a nested literal', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Box, Uri } from './types.js';
export function param(o: { a: Uri }): string { return o.a.toString(); }
export function nullable(o: { a: Uri | undefined }): string | undefined { return o.a?.toString(); }
export function generic(o: { a: Box<Uri> }): Uri { return o.a.get(); }
export function optional(o: { a?: Uri }): string | undefined { return o.a?.toString(); }
export function readonlyMember(o: { readonly a: Uri }): string { return o.a.toString(); }
export function nested(o: { a: { b: Uri } }): string { return o.a.b.toString(); }
export const arrow = (o: { a: Uri }): string => o.a.toString();
export class K { method(o: { a: Uri }): string { return o.a.toString(); } }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:arrow -> src/types.ts:Uri.toString',
        'POTENTIAL_CALL src/use.ts:K.method -> src/types.ts:Uri.toString',
        'POTENTIAL_CALL src/use.ts:generic -> src/types.ts:Box.get',
        'POTENTIAL_CALL src/use.ts:nullable -> src/types.ts:Uri.toString',
        'POTENTIAL_CALL src/use.ts:nested -> src/types.ts:Uri.toString',
        'POTENTIAL_CALL src/use.ts:optional -> src/types.ts:Uri.toString',
        'POTENTIAL_CALL src/use.ts:param -> src/types.ts:Uri.toString',
        'POTENTIAL_CALL src/use.ts:readonlyMember -> src/types.ts:Uri.toString',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('is a call on the type a field or a constructor parameter property is annotated with', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Uri } from './types.js';
export class Holder {
  private state: { a: Uri } = null as never;
  constructor(private readonly given: { b: Uri }) {}
  viaField(): string { return this.state.a.toString(); }
  viaProperty(): string { return this.given.b.toString(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:Holder.viaField -> src/types.ts:Uri.toString',
        'POTENTIAL_CALL src/use.ts:Holder.viaProperty -> src/types.ts:Uri.toString',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('is read through what the member\'s method returns, as a chain on a declared interface is', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Uri { with(): Other { return new Other(); } }\nexport class Other { go(): void {} }\n`,
      'src/use.ts': `import type { Uri } from './types.js';
export function chained(o: { a: Uri }): void { o.a.with().go(); }
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/types.ts:Uri.with -> src/types.ts:Other', 'POTENTIAL_CALL src/use.ts:chained -> src/types.ts:Other.go', 'POTENTIAL_CALL src/use.ts:chained -> src/types.ts:Uri.with'],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge for a member that is a union, an array, a type parameter, a generic whose argument is read, or is not written', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Other, Uri } from './types.js';
export function union(o: { a: Uri | Other }): string { return o.a.toString(); }
export function array(o: { a: Uri[] }): number { return o.a.push(); }
export function typeParameter<T extends { toString(): string }>(o: { a: T }): string { return o.a.toString(); }
export function absent(o: { a: Uri }): string { return o.zzz.toString(); }
export function onTheLiteral(o: { a: Uri }): string { return o.toString(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it('stores no edge for an index signature, a method signature, an intersection, a union of literals, or a member declared twice', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Other, Uri } from './types.js';
export function indexSignature(o: { [key: string]: Uri }): string { return o.anything.toString(); }
export function methodSignature(o: { a(): Uri }): string { return o.a().toString(); }
export function methodRead(o: { a(): Uri }): string { return o.a.toString(); }
export function intersection(o: { a: Uri } & { b: Other }): string { return o.a.toString(); }
export function unionOfLiterals(o: { a: Uri } | { a: Other }): string { return o.a.toString(); }
export function nullable(o: { a: Uri } | undefined): string | undefined { return o?.a.toString(); }
export function twice(o: { a: Uri; a(): Other }): string { return o.a.toString(); }
export function destructured({ a }: { a: Uri }): string { return a.toString(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it('stores no edge where the receiver\'s name is not the parameter, or the call is on an awaited member', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Other, Uri } from './types.js';
export function shadowed(o: { a: Uri }): string { { const o = make(); return o.a.toString(); } }
export function nestedParameter(o: { a: Uri }): () => string { return (o: { a: Other }) => o.a.toString(); }
export async function awaited(o: { a: Promise<Uri> }): Promise<string> { return (await o.a).toString(); }
declare function make(): { a: { toString(): string } };
`,
    });

    // The only edge is the call of `make()` itself.
    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:shadowed -> src/use.ts:make'], ['POTENTIAL_CALL']);
  });

  it('reads a static and an instance field of one name each on its own side, and none declared twice on a side', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Other, Uri } from './types.js';
export class Sides {
  private state: { a: Uri } = null as never;
  private static state: { a: Other } = null as never;
  read(): string { return this.state.a.toString(); }
  static readStatic(): string { return this.state.a.toString(); }
}
export class Twice {
  private state: { a: Uri } = null as never;
  private state: { a: Other } = null as never;
  read(): string { return this.state.a.toString(); }
}
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/use.ts:Sides.read -> src/types.ts:Uri.toString', 'POTENTIAL_CALL src/use.ts:Sides.readStatic -> src/types.ts:Other.toString'],
      ['POTENTIAL_CALL'],
    );
  });

  it('is a call on each member of a union alias the member is annotated with, unless the member was tested before the call', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Exec { kind = 'exec'; own(): void {} }\nexport class Load { kind = 'load'; own(): void {} }\nexport type Ctx = Exec | Load;\n`,
      'src/use.ts': `import type { Ctx } from './types.js';
export function plain(h: { ctx: Ctx }): void { h.ctx.own(); }
export function tested(h: { ctx: Ctx }): void { if (h.ctx.kind === 'exec') return; h.ctx.own(); }
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL (one of 2) src/use.ts:plain -> src/types.ts:Exec.own', 'POTENTIAL_CALL (one of 2) src/use.ts:plain -> src/types.ts:Load.own'],
      ['POTENTIAL_CALL'],
    );
  });

  it.each([
    { name: 'the method is removed from the named class', before: 'toString(): string { return \'\'; }', after: 'other(): void {}', edges: [] },
    { name: 'the method is added to the named class', before: 'other(): void {}', after: 'toString(): string { return \'\'; }', edges: ['-> src/types.ts:Uri.toString'] },
  ])('follows the named class in an incremental run when $name', async ({ before, after, edges }) => {
    const types = (members: string): string => `export class Uri { ${members} }\n`;
    writeFiles(dir, {
      'src/types.ts': types(before),
      'src/use.ts': `import type { Uri } from './types.js';\nexport function param(o: { a: Uri }): string { return o.a.toString(); }\n`,
    });
    await indexIncremental(dir);

    editFile(dir, 'src/types.ts', types(after));
    await indexIncremental(dir);

    await expectStoredEdges(dir, edges.map((edge) => `POTENTIAL_CALL src/use.ts:param ${edge}`), ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });
});
