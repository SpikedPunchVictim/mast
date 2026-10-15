import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  editFile,
  expectEdges,
  expectGraphEqualsFullIndex,
  expectMemberTypes,
  expectStoredEdges,
  indexIncremental,
  makeProject,
  writeFiles,
} from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on a member of a member (`a.b.m()`, `this.a.b.m()`): the
// declared type of each member on the way is stored when its file is indexed,
// and the call is placed by walking them (checker-widening, s25 and s26).
// ---------------------------------------------------------------------------

const TOOL = `export class Base { inherited(): void {} }
export class Tool extends Base { run(): void {} static make(): void {} name = ''; }
export class Other { run(): void {} }
`;
const HOLDER = `import { Tool, Other } from './tool.js';
export class Holder {
  tool: Tool;
  maybe: Tool | undefined;
  made = new Tool();
  static shared: Tool;
  either: Tool | Other;
  list: Tool[];
  plain = makeTool();
  constructor(readonly given: Tool, loose: Tool) { this.tool = given; this.list = [loose]; }
  get got(): Tool { return this.tool; }
}
export interface Shape { tool: Tool; nested: Holder }
declare function makeTool(): Tool;
`;
/** The calls `HOLDER` itself makes, in its field initializers. */
const HOLDER_CALLS = [
  'POTENTIAL_CALL src/holder.ts:Holder -> src/holder.ts:makeTool',
  'POTENTIAL_CALL src/holder.ts:Holder -> src/tool.ts:Tool',
];
/** A holder that calls nothing. */
const PLAIN = `import type { Tool, Other } from './tool.js';
export class Holder { tool!: Tool; other!: Other; }
`;

describe('a call on a member of a member', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('member-chain-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores what each member is declared to be, for the forms that name one type', async () => {
    writeFiles(dir, { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER });

    await expectMemberTypes(dir, [
      'src/holder.ts:Holder.given is src/tool.ts:Tool',
      'src/holder.ts:Holder.got is src/tool.ts:Tool',
      'src/holder.ts:Holder.made is src/tool.ts:Tool',
      'src/holder.ts:makeTool() is src/tool.ts:Tool',
      'src/holder.ts:Holder.maybe is src/tool.ts:Tool',
      'src/holder.ts:Holder.tool is src/tool.ts:Tool',
      'src/holder.ts:Shape.nested is src/holder.ts:Holder',
      'src/holder.ts:Shape.tool is src/tool.ts:Tool',
      'static src/holder.ts:Holder.shared is src/tool.ts:Tool',
    ]);
  });

  it('follows a field of a parameter, of a field, and of a `this` parameter', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/holder.ts': HOLDER,
      'src/use.ts': `import type { Holder, Shape } from './holder.js';
export function onParam(h: Holder): void { h.tool.run(); }
export function onThis(this: Shape): void { this.tool.run(); }
export function twoDeep(s: Shape): void { s.nested.tool.run(); }
export class User {
  constructor(private readonly holder: Holder) {}
  viaField(): void { this.holder.tool.run(); }
}
`,
    });

    await expectEdges(dir, [
      ...HOLDER_CALLS,
      'POTENTIAL_CALL src/use.ts:User.viaField -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:onParam -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:onThis -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:twoDeep -> src/tool.ts:Tool.run',
    ], ['POTENTIAL_CALL']);
  });

  it('reads each form of member, and a member written with `?.`, `!` or parentheses', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/holder.ts': HOLDER,
      'src/use.ts': `import { Holder } from './holder.js';
export function maybe(h: Holder): void { h.maybe?.run(); }
export function made(h: Holder): void { h.made.run(); }
export function given(h: Holder): void { h.given.run(); }
export function got(h: Holder): void { h.got.run(); }
export function nonNull(h: Holder): void { h.maybe!.run(); }
export function optional(h?: Holder): void { h?.tool.run(); }
export function parens(h: Holder): void { (h.tool).run(); }
export function shared(): void { Holder.shared.run(); }
export function onNew(): void { new Holder(null as never, null as never).tool.run(); }
export function inherited(h: Holder): void { h.tool.inherited(); }
`,
    });

    await expectEdges(dir, [
      ...HOLDER_CALLS,
      'POTENTIAL_CALL src/use.ts:given -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:got -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:inherited -> src/tool.ts:Base.inherited',
      'POTENTIAL_CALL src/use.ts:made -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:maybe -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:nonNull -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:onNew -> src/holder.ts:Holder.constructor',
      'POTENTIAL_CALL src/use.ts:onNew -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:optional -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:parens -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:shared -> src/tool.ts:Tool.run',
    ], ['POTENTIAL_CALL']);
  });

  it('follows a field the class inherits, in a chain and on `this`', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/holder.ts': HOLDER,
      'src/sub.ts': `import { Holder } from './holder.js';
export class Sub extends Holder {
  own(): void { this.tool.run(); }
  static ownStatic(): void { this.shared.run(); }
}
`,
      'src/use.ts': `import type { Sub } from './sub.js';
export function onSub(s: Sub): void { s.tool.run(); }
`,
    });

    await expectEdges(dir, [
      ...HOLDER_CALLS,
      'POTENTIAL_CALL src/sub.ts:Sub.own -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/sub.ts:Sub.ownStatic -> src/tool.ts:Tool.run',
      'POTENTIAL_CALL src/use.ts:onSub -> src/tool.ts:Tool.run',
    ], ['POTENTIAL_CALL']);
  });

  it('stores no edge where a member on the way does not say one type', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/holder.ts': HOLDER,
      'src/sub.ts': `import { Holder } from './holder.js';
import type { Tool } from './tool.js';
declare function anything(): never;
export class Hides extends Holder { override tool = anything(); }
export class Generic<T extends Tool> { item: T; constructor(item: T) { this.item = item; } }
`,
      'src/use.ts': `import { Holder } from './holder.js';
import type { Generic, Hides } from './sub.js';
import type { Tool } from './tool.js';
export function union(h: Holder): void { h.either.run(); }
export function array(h: Holder): void { h.list.run(); }
export function inferred(h: Holder): void { h.plain.run(); }
export function notAProperty(h: Holder): void { h.loose.run(); }
export function instanceReadOnTheClass(): void { Holder.tool.run(); }
export function staticReadOnAnInstance(h: Holder): void { h.shared.run(); }
export function hidden(h: Hides): void { h.tool.run(); }
export function typeParameter(g: Generic<Tool>): void { g.item.run(); }
export function noSuchMethod(h: Holder): void { h.tool.absent(); }
export function aField(h: Holder): void { h.tool.name(); }
export function staticOfTheType(h: Holder): void { h.tool.make(); }
export function computed(h: Holder, k: 'tool'): void { h[k].run(); }
export function throughACall(h: Holder): void { h.toString().run(); }
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/sub.ts:Hides -> src/sub.ts:anything', ...HOLDER_CALLS], ['POTENTIAL_CALL']);
  });

  it.each([
    { name: 'the field is declared with another type', file: 'src/holder.ts', after: PLAIN.replace('tool!: Tool;', 'tool!: Other;'), edges: ['POTENTIAL_CALL src/CALLER:onParam -> src/tool.ts:Other.run'] },
    { name: 'the field loses its annotation', file: 'src/holder.ts', after: PLAIN.replace('tool!: Tool;', 'tool = null as never;'), edges: [] },
    { name: 'the type loses the method', file: 'src/tool.ts', after: TOOL.replace('run(): void {} static', 'walk(): void {} static'), edges: [] },
    { name: 'the body of the method changes', file: 'src/tool.ts', after: TOOL.replace('run(): void {} static', 'run(): void { void 0; } static'), edges: ['POTENTIAL_CALL src/CALLER:onParam -> src/tool.ts:Tool.run'] },
    { name: 'the type is renamed', file: 'src/tool.ts', after: TOOL.replace('class Tool', 'class Tool2'), edges: [] },
  ])('follows the chain in an incremental run when $name', async ({ file, after, edges }) => {
    // The caller sorts before the files it reads in one project and after them in the other.
    for (const caller of ['a-use.ts', 'z-use.ts']) {
      const project = makeProject('member-chain-incremental');
      try {
        writeFiles(project, {
          'src/tool.ts': TOOL,
          'src/holder.ts': PLAIN,
          [`src/${caller}`]: `import type { Holder } from './holder.js';\nexport function onParam(h: Holder): void { h.tool.run(); }\n`,
        });
        await expectEdges(project, [`POTENTIAL_CALL src/${caller}:onParam -> src/tool.ts:Tool.run`], ['POTENTIAL_CALL']);

        editFile(project, file, after);
        await indexIncremental(project);

        await expectStoredEdges(project, edges.map((edge) => edge.replace('CALLER', caller)), ['POTENTIAL_CALL']);
        await expectGraphEqualsFullIndex(project);
      } finally {
        rmSync(project, { recursive: true, force: true });
      }
    }
  });

  it('follows a field of a union alias only when every member declares it with the same type', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class X { m(): void {} }
export class Y { m(): void {} }
export class A { f: X = new X(); }
export class B { f: Y = new Y(); }
export type Either = A | B;
`,
      'src/use.ts': `import type { A, B, Either } from './types.js';
export function written(u: A | B): void { u.f.m(); }
export function aliased(u: Either): void { u.f.m(); }
export function aliasedSecond(u: Either): void { if ('f' in u) u.f.m(); }
`,
      'src/same.ts': `import type { X } from './types.js';
export class C { f!: X; }
export class D { f!: X; }
export type Same = C | D;
export function same(u: Same): void { u.f.m(); }
export function sameWritten(u: C | D): void { u.f.m(); }
`,
    });

    // `sameWritten` has no edge: a union written in the annotation starts no chain yet.
    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/same.ts:same -> src/types.ts:X.m', 'POTENTIAL_CALL src/types.ts:A -> src/types.ts:X', 'POTENTIAL_CALL src/types.ts:B -> src/types.ts:Y'],
      ['POTENTIAL_CALL'],
    );
  });

  it('stops at a subclass that declares the member with a quoted or a computed name', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/sub.ts': `import { Tool } from './tool.js';
declare function anything(): never;
const key = 'a';
export class P { a: Tool = new Tool(); static s: Tool = new Tool(); run(): void {} }
export class Quoted extends P { 'a' = anything(); }
export class Double extends P { "a" = anything(); }
export class Computed extends P { [key] = anything(); }
export class Literal extends P { ['a'] = anything(); }
export class QuotedMethod extends P { 'run' = anything(); }
export class ComputedMethod extends P { [key] = anything(); }
export class Inside extends P { 'a' = anything(); i(): void { this.a.run(); } }
export class OfSymbol extends P { [Symbol.toStringTag] = 'x'; }
`,
      'src/use.ts': `import type { Quoted, Double, Computed, Literal, QuotedMethod, ComputedMethod, OfSymbol } from './sub.js';
export function quoted(c: Quoted): void { c.a.run(); }
export function double(c: Double): void { c.a.run(); }
export function computed(c: Computed): void { c.a.run(); }
export function literal(c: Literal): void { c.a.run(); }
export function quotedMethod(c: QuotedMethod): void { c.run(); }
export function computedMethod(c: ComputedMethod): void { c.run(); }
export function ofSymbol(c: OfSymbol): void { c.a.run(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/sub.ts:P -> src/tool.ts:Tool',
        ...['Quoted', 'Double', 'Computed', 'Literal', 'QuotedMethod', 'ComputedMethod', 'Inside'].map((c) => `POTENTIAL_CALL src/sub.ts:${c} -> src/sub.ts:anything`),
        'POTENTIAL_CALL src/use.ts:ofSymbol -> src/tool.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stops at a class whose static member a namespace of its name may declare', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/merged.ts': `import { Tool } from './tool.js';
export class PM { static b: Tool = new Tool(); }
export class Merged extends PM {}
export namespace Merged { export const b = { run(): void {} }; }
export function use(): void { Merged.b.run(); }
export class PF { static b(): void {} }
export class MergedMethod extends PF {}
export namespace MergedMethod { export const b = (): void => {}; }
export function direct(): void { MergedMethod.b(); }
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/merged.ts:PM -> src/tool.ts:Tool'], ['POTENTIAL_CALL']);
  });

  it('reads no member of a JavaScript class, where an assignment to `this.a` says what it is', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/base.ts': `import { Tool } from './tool.js';
export class TypedBase { a: Tool = new Tool(); run(): void {} }
`,
      'src/k.js': `import { Tool, Other } from './tool.js';
import { TypedBase } from './base.js';
class J2 { a = new Tool(); }
class J3 extends J2 { constructor() { super(); this.a = new Other(); } m() { this.a.run(); } }
class J4 extends TypedBase { constructor() { super(); this.a = new Other(); this.run = () => {}; } }
export function own() { new J2().a.run(); }
export function inherited() { new J3().a.run(); }
export function overTyped() { new J4().a.run(); }
export function method() { new J4().run(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/base.ts:TypedBase -> src/tool.ts:Tool',
        'POTENTIAL_CALL src/k.js:J2 -> src/tool.ts:Tool',
        'POTENTIAL_CALL src/k.js:J3.constructor -> src/tool.ts:Other',
        'POTENTIAL_CALL src/k.js:J4.constructor -> src/tool.ts:Other',
        'POTENTIAL_CALL src/k.js:own -> src/k.js:J2',
        'POTENTIAL_CALL src/k.js:inherited -> src/k.js:J3.constructor',
        'POTENTIAL_CALL src/k.js:overTyped -> src/k.js:J4.constructor',
        'POTENTIAL_CALL src/k.js:method -> src/k.js:J4.constructor',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('keeps two chains of one caller apart, reads an instance member after a static one, and stops at a method of the name', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/two.ts': `import type { Tool, Other } from './tool.js';
export class Two { tool!: Tool; other!: Other; static tool: Other; static inst: Two; }
export class FieldAbove { tool!: Tool; }
export class MethodBelow extends FieldAbove { tool(): void {} }
`,
      'src/use.ts': `import { Two, type MethodBelow } from './two.js';
export function both(t: Two): void { t.tool.run(); t.other.run(); }
export function sides(): void { Two.inst.tool.run(); }
export function method(m: MethodBelow): void { m.tool.run(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:both -> src/tool.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:both -> src/tool.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:sides -> src/tool.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no type for a member whose name is a function or an enum', async () => {
    writeFiles(dir, {
      'src/kinds.ts': `export function Fn(this: unknown): void {}
export enum Kind { A }
export class Made { f = new Fn(); k!: Kind; }
`,
    });

    await expectMemberTypes(dir, []);
  });

  it('follows the chain in an incremental run when the barrel a member\'s type comes through names another file', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/tool2.ts': `export class Tool { run(): void {} }\n`,
      'src/barrel.ts': `export { Tool } from './tool.js';\n`,
      'src/holder.ts': `import type { Tool } from './barrel.js';\nexport class Holder { tool!: Tool; }\n`,
      'src/use.ts': `import type { Holder } from './holder.js';\nexport function use(h: Holder): void { h.tool.run(); }\n`,
    });
    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:use -> src/tool.ts:Tool.run'], ['POTENTIAL_CALL']);

    editFile(dir, 'src/barrel.ts', `export { Tool } from './tool2.js';\n`);
    await indexIncremental(dir);

    await expectStoredEdges(dir, ['POTENTIAL_CALL src/use.ts:use -> src/tool2.ts:Tool.run'], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });

  it.each(['a-use', 'z-use'])('places the call again when the type is rewritten and the caller (%s) is in another batch than the holder', async (use) => {
    // Twenty more files with an edge into the type's file: with the holder and the caller, more than one batch.
    const fillers = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`src/f${String(i).padStart(2, '0')}.ts`, `import type { Tool } from './tool.js';\nexport function f${i}(t: Tool): void { t.inherited(); }\n`]));
    const fillerEdges = Array.from({ length: 20 }, (_, i) => `POTENTIAL_CALL src/f${String(i).padStart(2, '0')}.ts:f${i} -> src/tool.ts:Base.inherited`);
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/m-holder.ts': PLAIN,
      [`src/${use}.ts`]: `import type { Holder } from './m-holder.js';\nexport function use(h: Holder): void { h.tool.run(); }\n`,
      ...fillers,
    });
    await indexIncremental(dir);

    editFile(dir, 'src/tool.ts', TOOL.replace('run(): void {}', 'run(): void { void 0; }'));
    await indexIncremental(dir);

    await expectStoredEdges(dir, [`POTENTIAL_CALL src/${use}.ts:use -> src/tool.ts:Tool.run`, ...fillerEdges], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });

  it('reads no class out of an intersection whose first part is an object type written out', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/both.ts': `import type { Tool, Other } from './tool.js';
export interface Wrapper { tool: Other; run(): void }
export class C { first!: { tool: Tool } & Wrapper; last!: Wrapper & { tool: Tool }; }
export function chained(c: C): void { c.first.tool.run(); }
export function direct(p: { run(): string } & Wrapper): void { p.run(); }
export function chainedLast(c: C): void { c.last.tool.run(); }
export function directLast(p: Wrapper & { run(): string }): void { p.run(); }
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/both.ts:chainedLast -> src/tool.ts:Other.run', 'POTENTIAL_CALL src/both.ts:directLast -> src/both.ts:Wrapper.run'],
      ['POTENTIAL_CALL'],
    );
  });

  it('places the call in an incremental run once the type a field names has a file', async () => {
    writeFiles(dir, {
      'src/holder.ts': `import type { Late } from './late.js';\nexport class Holder { late: Late; constructor(late: Late) { this.late = late; } }\n`,
      'src/a-use.ts': `import type { Holder } from './holder.js';\nexport function onParam(h: Holder): void { h.late.run(); }\n`,
    });
    await expectEdges(dir, [], ['POTENTIAL_CALL']);

    writeFiles(dir, { 'src/late.ts': `export class Late { run(): void {} }\n` });
    await indexIncremental(dir);

    await expectStoredEdges(dir, ['POTENTIAL_CALL src/a-use.ts:onParam -> src/late.ts:Late.run'], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });

  it('places the call in an incremental run once the parent that declares the field has a file', async () => {
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/sub.ts': `import { Parent } from './parent.js';\nexport class Sub extends Parent {}\n`,
      'src/mid.ts': `import type { Sub } from './sub.js';\nexport interface Mid { sub: Sub }\n`,
      'src/a-use.ts': `import type { Mid } from './mid.js';\nexport function onSub(m: Mid): void { m.sub.tool.run(); }\n`,
    });
    await expectEdges(dir, [], ['POTENTIAL_CALL']);

    writeFiles(dir, { 'src/parent.ts': `import type { Tool } from './tool.js';\nexport class Parent { tool!: Tool; }\n` });
    await indexIncremental(dir);

    await expectStoredEdges(dir, ['POTENTIAL_CALL src/a-use.ts:onSub -> src/tool.ts:Tool.run'], ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });

  it.each([
    { name: 'the parent that declares the field is another class', before: 'Holder', after: 'Empty', edges: [] },
    { name: 'a parent that declares the field is added', before: 'Empty', after: 'Holder', edges: ['POTENTIAL_CALL src/a-use.ts:onSub -> src/tool.ts:Tool.run'] },
  ])('follows the chain in an incremental run when $name', async ({ before, after, edges }) => {
    const sub = (parent: string): string => `import { Holder } from './holder.js';\nexport class Empty {}\nexport class Sub extends ${parent} {}\nexport type Keep = Holder;\n`;
    writeFiles(dir, {
      'src/tool.ts': TOOL,
      'src/holder.ts': PLAIN,
      'src/sub.ts': sub(before),
      'src/mid.ts': `import type { Sub } from './sub.js';\nexport interface Mid { sub: Sub }\n`,
      'src/a-use.ts': `import type { Mid } from './mid.js';\nexport function onSub(m: Mid): void { m.sub.tool.run(); }\n`,
    });
    await indexIncremental(dir);

    editFile(dir, 'src/sub.ts', sub(after));
    await indexIncremental(dir);

    await expectStoredEdges(dir, edges, ['POTENTIAL_CALL']);
    await expectGraphEqualsFullIndex(dir);
  });
});
