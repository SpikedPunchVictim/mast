import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../graph/db.js';
import { configFor, editFile, expectEdges, expectGraphEqualsFullIndex, expectStoredEdges, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A receiver declared with a union whose members lead to several declarations
// of the method: an edge to each, marked with how many there are, unless the
// receiver is tested or assigned to before the call (rule C2 of s23).
// ---------------------------------------------------------------------------

const TYPES = `export interface Base { getNode(): string }
export interface Exec extends Base { run(): void; own(): void; kind: string; isExec(): boolean }
export interface Load extends Base { load(): void; own(): void; kind: string; isExec(): boolean }
export interface Hook extends Base { hook(): void; own(): void }
export class Alone { getNode(): string { return ''; } }
export type Ctx = Exec | Load;
export type Maybe = Exec | Load | undefined;
export type WithAlone = Exec | Alone;
`;
const WIDE = `import type { Ctx, Hook } from './types.js';
export type Wide = Ctx | Hook;
export type Mine = Ctx;
export type Twice = Ctx | Wide;
`;

describe('a call on a union receiver whose members declare the method separately', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('union-several-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores an edge to the declaration of each member, marked with how many there are', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Alone, Exec, Hook, Load } from './types.js';
export function onThis(this: Exec | Load): void { this.own(); }
export function onParam(c: Exec | Load | null): void { c?.own(); }
export function three(c: Exec | (Load | Hook)): void { c.own(); }
export function inherited(c: Exec | Alone): void { c.getNode(); }
export class Holder {
  constructor(private readonly ctx: Exec | Load) {}
  viaField(): void { this.ctx.own(); }
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder.viaField -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder.viaField -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:inherited -> src/types.ts:Alone.getNode',
      'POTENTIAL_CALL (one of 2) src/use.ts:inherited -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL (one of 2) src/use.ts:onParam -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:onParam -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:onThis -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:onThis -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:three -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:three -> src/types.ts:Hook.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:three -> src/types.ts:Load.own',
    ], ['POTENTIAL_CALL']);
  });

  it('stores none when a member does not declare the method or has no row', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Hook, Load } from './types.js';
import type { Outside } from 'not-indexed';
export function oneLacks(c: Exec | Load | Hook): void { c.run(); }
export function outside(c: Exec | Load | Outside): void { c.own(); }
export function objectType(c: Exec | Load | { own(): void }): void { c.own(); }
export function aField(c: Exec | Load | { own: () => void }): void { c.own(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it.each([
    { name: 'instanceof', before: 'const is = c instanceof Object;' },
    { name: 'instanceof on a property of it', before: 'const is = c.kind instanceof Object;' },
    { name: 'typeof on a property of it', before: 'const t = typeof c.kind;' },
    { name: 'typeof on what a method of it returns', before: 'const t = typeof c.isExec();' },
    { name: 'a comparison with another value', before: 'if (c === other) return;' },
    { name: 'typeof', before: "const t = typeof c === 'object';" },
    { name: 'in', before: "const has = 'run' in c;" },
    { name: 'a property of it in an if', before: "if (c.kind === 'exec') return;" },
    { name: 'a method of it in an if', before: 'if (c.isExec()) return;' },
    { name: 'a call that is given it in an if', before: 'if (check(c)) return;' },
    { name: 'a property of it before &&', before: "const e = c.kind === 'exec' && true;" },
    { name: 'a property of it before ||', before: "const e = c.kind === 'exec' || true;" },
    { name: 'a property of it before ??', before: 'const e = c.kind ?? true;' },
    { name: 'a property of it in a conditional', before: "const e = c.kind === 'exec' ? 1 : 2;" },
    { name: 'a property of it in a while', before: "while (c.kind === 'never') break;" },
    { name: 'a property of it in a do', before: "do { break; } while (c.kind === 'never');" },
    { name: 'a property of it in a switch', before: 'switch (c.kind) { default: }' },
    { name: 'it in a switch', before: 'switch (c) { default: }' },
    { name: 'an assignment to it', before: 'c = other;' },
    { name: 'a compound assignment to it', before: 'c ??= other;' },
    { name: 'a test in an arrow around the call', before: "if (c.kind === 'exec') return; [1].forEach(() => {", after: '});' },
    // A condition with no comparison in it: only where it is written makes it a test.
    { name: 'a property of it alone before ||', before: 'const e = c.kind || true;' },
    { name: 'a property of it alone in a conditional', before: 'const e = c.kind ? 1 : 2;' },
    { name: 'a method of it alone in a while', before: 'while (c.isExec()) break;' },
    { name: 'a method of it alone in a do', before: 'do { break; } while (c.isExec());' },
    { name: 'a method of it alone in a for', before: 'for (; c.isExec();) break;' },
    // What a review of the first build found the rule as measured did not see (D198).
    { name: 'a call that is given it, which may assert its type', before: 'check(c);' },
    { name: 'a call that is given it, kept in a constant', before: 'const ok = check(c); if (ok) return;' },
    { name: 'a property of it kept in a constant', before: "const k = c.kind; if (k === 'exec') return;" },
    { name: 'a property taken out of it by a pattern', before: "const { kind } = c; if (kind === 'exec') return;" },
    { name: 'a comparison kept in a constant', before: "const isExec = c.kind === 'exec'; if (isExec) return;" },
    { name: 'a comparison in a case', before: "switch (true) { case c.kind === 'exec': return; default: }" },
    { name: 'a call in a case', before: 'switch (true) { case c.isExec(): return; default: }' },
    { name: 'a comparison in a for', before: "for (; c.kind === 'never';) break;" },
    { name: 'a test around a function expression the call is in', before: "if (c.kind === 'exec') return; const g = function (): void {", after: '}; g();' },
  ])('stores none after $name', async ({ before, after }) => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Load } from './types.js';
export function guarded(c: Exec | Load, other: Exec, check: (x: unknown) => boolean): void {
  ${before}
  c.own();
  ${after ?? ''}
}
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it.each([
    { name: 'a test for being there in an if', before: 'if (c) { void 0; }' },
    { name: 'a negated test for being there', before: 'if (!c) return;' },
    { name: 'a test for being there before &&', before: 'const e = c && true;' },
    { name: 'a comparison with undefined', before: 'if (c === undefined) return;' },
    { name: 'a comparison with null', before: 'if (c != null) { void 0; }' },
    { name: 'a test of another name', before: "if (other.kind === 'exec') return;" },
    { name: 'a test of a longer path', before: "const d = { e: c }; if (d.e.kind === 'exec') return;" },
    { name: 'a test of a property of its name on another object', before: "const d = { c }; if (d.c.kind === 'exec') return;" },
    { name: 'a test in a function written before the call', before: "const f = function (c: Exec | Load): void { if (c.kind === 'exec') return; }; void f;" },
    { name: 'an assignment from it', before: 'const d = c; void d;' },
    { name: 'a method of it called', before: 'c.own();' },
    { name: 'what a method of it returns kept in a constant', before: 'const is = c.own(); void is;' },
    { name: 'a property of it given to a call', before: 'void String(c.kind);' },
    { name: 'a test after the call', before: '', after: "if (c.kind === 'exec') return;" },
    { name: 'a test in the function before', before: '', above: "export function earlier(c: Exec | Load): void { if (c.kind === 'exec') return; }" },
  ])('stores the edges after $name', async ({ before, after, above }) => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Load } from './types.js';
${above ?? ''}
export function open(c: Exec | Load, other: Exec): void {
  ${before}
  c.own();
  ${after ?? ''}
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/use.ts:open -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:open -> src/types.ts:Load.own',
    ], ['POTENTIAL_CALL']);
  });

  it('does not read a test in one top-level arrow as a test in the next', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Load } from './types.js';
export const first = (c: Exec | Load): boolean => c.kind === 'exec';
export const second = (c: Exec | Load): void => { c.own(); };
export class Holder {
  constructor(private readonly c: Exec | Load) {}
  isExec(): boolean { return this.c.kind === 'exec'; }
  run = (): void => { this.c.own(); };
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:second -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:second -> src/types.ts:Load.own',
    ], ['POTENTIAL_CALL']);
  });

  it.each([
    { name: 'first', body: 'c.own(); d.own();' },
    { name: 'second', body: 'd.own(); c.own();' },
  ])('marks a declaration two calls of one caller reach with the smaller count, the smaller written $name', async ({ body }) => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Hook, Load } from './types.js';
export function both(c: Exec | Load, d: Exec | Load | Hook): void { ${body} }
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/use.ts:both -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:both -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:both -> src/types.ts:Hook.own',
    ], ['POTENTIAL_CALL']);
  });

  it('does not read a constant set to a field as a test of the field', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Load } from './types.js';
export class Holder {
  constructor(private readonly ctx: Exec | Load) {}
  run(): void { const held = this.ctx; void held; this.ctx.own(); }
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder.run -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder.run -> src/types.ts:Load.own',
    ], ['POTENTIAL_CALL']);
  });

  it('keeps the edge of a tested receiver whose members share the declaration', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Load } from './types.js';
export function tested(c: Exec | Load): void { if (c.kind === 'exec') return; c.getNode(); }
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:tested -> src/types.ts:Base.getNode'], ['POTENTIAL_CALL']);
  });

  it('reads the guard on the receiver as it is written, a field with its `this`', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Load } from './types.js';
export class Holder {
  constructor(private readonly ctx: Exec | Load, private readonly other: Exec | Load) {}
  tested(): void { if (this.ctx.kind === 'exec') return; this.ctx.own(); }
  otherTested(): void { if (this.other.kind === 'exec') return; this.ctx.own(); }
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder.otherTested -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder.otherTested -> src/types.ts:Load.own',
    ], ['POTENTIAL_CALL']);
  });

  it.each([
    { name: 'first', body: 'e.own(); c.own();' },
    { name: 'second', body: 'c.own(); e.own();' },
  ])('keeps the edge of a call that names one declaration unmarked, written $name', async ({ body }) => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Load } from './types.js';
export function both(c: Exec | Load, e: Exec): void { ${body} }
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/use.ts:both -> src/types.ts:Load.own',
      'POTENTIAL_CALL src/use.ts:both -> src/types.ts:Exec.own',
    ], ['POTENTIAL_CALL']);
  });

  it('keeps the line of the call that names one declaration, not of the one it replaced', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Exec, Load } from './types.js';
export function both(c: Exec | Load, e: Exec): void {
  c.own();
  e.own();
}
`,
    });
    await indexIncremental(dir);

    const db = openDatabase(configFor(dir).resolved_state_dir);
    try {
      const rows = await db.selectFrom('edges').select(['call_line', 'one_of']).where('edge_type', '=', 'POTENTIAL_CALL').orderBy('call_line').execute();
      expect(rows).toEqual([{ call_line: 3, one_of: 2 }, { call_line: 4, one_of: null }]);
    } finally {
      await db.destroy();
    }
  });

  it.each([
    { name: 'a member stops declaring the method', types: TYPES.replace('load(): void; own(): void;', 'load(): void;'), after: [] },
    { name: 'the members come to share the declaration', types: TYPES.replace(/ own\(\): void;/g, '').replace('getNode(): string }', 'getNode(): string; own(): void }'), after: [
      'POTENTIAL_CALL src/z-use.ts:inline -> src/types.ts:Base.own',
    ] },
  ])('follows the union in an incremental run when $name', async ({ types, after }) => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/z-use.ts': `import type { Exec, Load } from './types.js';
export function inline(this: Exec | Load): void { this.own(); }
`,
    });
    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/z-use.ts:inline -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/z-use.ts:inline -> src/types.ts:Load.own',
    ], ['POTENTIAL_CALL']);

    editFile(dir, 'src/types.ts', types);
    await indexIncremental(dir);

    await expectStoredEdges(dir, after, ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });

  it('follows the union in an incremental run when the caller gains a guard', async () => {
    const use = (guard: string): string => `import type { Exec, Load } from './types.js';
export function inline(c: Exec | Load): void { ${guard} c.own(); }
`;
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/use.ts': use('') });
    await indexIncremental(dir);

    editFile(dir, 'src/use.ts', use("if (c.kind === 'exec') return;"));
    await indexIncremental(dir);

    await expectStoredEdges(dir, [], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });

  it('stores an edge to each when the union is behind a type alias, an alias of one, or an alias in a written union', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/wide.ts': WIDE,
      'src/use.ts': `import type { Ctx, Exec, Hook, Maybe, WithAlone } from './types.js';
import type { Mine, Twice, Wide } from './wide.js';
export function alias(this: Ctx): void { this.own(); }
export function maybe(c: Maybe): void { c?.own(); }
export function inherited(c: WithAlone): void { c.getNode(); }
export function wide(c: Wide): void { c.own(); }
export function renamed(c: Mine): void { c.own(); }
export function twice(c: Twice): void { c.own(); }
export function aliasAndName(c: Ctx | Hook): void { c.own(); }
export function aliasAndItsMember(c: Ctx | Exec): void { c.own(); }
export class Holder {
  constructor(private readonly ctx: Ctx) {}
  viaField(): void { this.ctx.own(); }
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder.viaField -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:Holder.viaField -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:alias -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:alias -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:aliasAndItsMember -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:aliasAndItsMember -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:aliasAndName -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:aliasAndName -> src/types.ts:Hook.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:aliasAndName -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:inherited -> src/types.ts:Alone.getNode',
      'POTENTIAL_CALL (one of 2) src/use.ts:inherited -> src/types.ts:Base.getNode',
      'POTENTIAL_CALL (one of 2) src/use.ts:maybe -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:maybe -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:renamed -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:renamed -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:twice -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:twice -> src/types.ts:Hook.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:twice -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:wide -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:wide -> src/types.ts:Hook.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:wide -> src/types.ts:Load.own',
    ], ['POTENTIAL_CALL']);
  });

  // D223: vscode writes `type ContextKeyExpression = (\n  A\n  | B\n)`. The
  // parentheses wrap the union, and an alias read only as a bare union had no edge.
  it('stores an edge to each when the union behind the alias is in parentheses (D223)', async () => {
    writeFiles(dir, {
      'src/types.ts': `${TYPES}export type Paren = (
  Exec
  | Load
);
export type Grouped = (Exec | Load) | Hook;
`,
      'src/use.ts': `import type { Grouped, Paren } from './types.js';
export function paren(c: Paren): void { c.own(); }
export function grouped(c: Grouped): void { c.own(); }
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 3) src/use.ts:grouped -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:grouped -> src/types.ts:Hook.own',
      'POTENTIAL_CALL (one of 3) src/use.ts:grouped -> src/types.ts:Load.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:paren -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/use.ts:paren -> src/types.ts:Load.own',
    ], ['POTENTIAL_CALL']);
  });

  it('stores none through an alias when a member lacks the method, has no row, is written out, or the alias is more than a union', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/wide.ts': WIDE,
      'src/use.ts': `import type { Ctx, Exec, Hook, Load } from './types.js';
import type { Wide } from './wide.js';
import type { Outside } from 'not-indexed';
type WithOutside = Exec | Load | Outside;
type WithObject = Exec | Load | { own(): void };
type WithField = Ctx & { own: () => void };
type Both = Ctx & Hook;
type Loop = Exec | Round;
type Round = Load | Loop;
type Shaped<T> = Exec | Load | T;
type Picked = Ctx & Pick<Hook, 'own'>;
const Dual = class { other(): void {} };
type Dual = Exec | Load;
export function oneLacks(c: Ctx): void { c.run(); }
export function deepLacks(c: Wide): void { c.run(); }
export function outside(c: WithOutside): void { c.own(); }
export function objectType(c: WithObject): void { c.own(); }
export function aField(c: WithField): void { c.own(); }
export function intersection(c: Both): void { c.hook(); c.load(); c.own(); }
export function loop(c: Loop): void { c.own(); }
export function generic(c: Shaped<Hook>): void { c.own(); }
export function tested(c: Ctx): void { if (c.kind === 'exec') return; c.own(); }
export function throughAMember(c: Ctx): void { c.kind.own(); }
export function picked(c: Picked): void { c.own(); }
export function ofTheValue(): void { const d = new Dual(); d.own(); }
`,
    });

    // The one edge is `new Dual()`, to the value of the name.
    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:ofTheValue -> src/use.ts:Dual'], ['POTENTIAL_CALL']);
  });

  it.each([
    { name: 'gains a member that declares the method', before: 'Exec | Load', after: 'Exec | Load | Hook' },
    { name: 'gains a member that does not', before: 'Exec | Load', after: 'Exec | Load | Alone' },
    { name: 'loses a member', before: 'Exec | Load | Hook', after: 'Exec | Load' },
    { name: 'comes down to one member', before: 'Exec | Load', after: 'Exec' },
    { name: 'becomes an intersection', before: 'Exec | Load', after: 'Exec & Load' },
    { name: 'becomes a union', before: 'Exec & Load', after: 'Exec | Load' },
  ])('follows the alias in an incremental run when it $name', async ({ before, after }) => {
    const ctx = (parts: string): string => `import type { Alone, Exec, Hook, Load } from './types.js';\nexport type Changing = ${parts};\nexport type Unused = Alone | Hook;\n`;
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/ctx.ts': ctx(before),
      'src/n-mine.ts': `import type { Changing } from './ctx.js';\nexport type Mine = Changing;\n`,
      'src/z-use.ts': `import type { Changing } from './ctx.js';
import type { Mine } from './n-mine.js';
export function direct(c: Changing): void { c.own(); }
export function renamed(c: Mine): void { c.own(); }
`,
    });
    await indexIncremental(dir);

    editFile(dir, 'src/ctx.ts', ctx(after));
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });

  it('follows the alias in an incremental run when a member it names stops declaring the method', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/z-use.ts': `import type { Ctx } from './types.js';\nexport function alias(c: Ctx): void { c.own(); }\n`,
    });
    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/z-use.ts:alias -> src/types.ts:Exec.own',
      'POTENTIAL_CALL (one of 2) src/z-use.ts:alias -> src/types.ts:Load.own',
    ], ['POTENTIAL_CALL']);

    editFile(dir, 'src/types.ts', TYPES.replace('load(): void; own(): void;', 'load(): void;'));
    await indexIncremental(dir);

    await expectStoredEdges(dir, [], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });
});
