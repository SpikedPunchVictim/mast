import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configFor, dumpGraph, editFile, expectGraphEqualsFullIndex, expectMemberTypes, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on a member whose type is written as an intersection
// (`helpers: ReqH & BinH`), and on a member written in an object type of a
// type alias (`type Exec = Base & { helpers: … }`): checker-widening, stage 7
// of the member types.
// ---------------------------------------------------------------------------

const TYPES = `import type { Outside } from 'outside-pkg';
export interface Base { getNode(): string }
export interface StreamH { stream(): void }
export interface ReqH { request(u: string): string }
export interface BinH extends StreamH { getBinary(id: string): string }
export interface Both { request(u: string): string; other(): void }
export interface FieldH { getBinary: (id: string) => string }
export interface Load extends Base { helpers: ReqH & BinH; make(): ReqH & BinH; later: Promise<ReqH & BinH> }
export interface WithLit { helpers: ReqH & BinH & { extra(): void } }
export interface LitFirst { helpers: { extra(): void } & ReqH }
export interface LitMiddle { helpers: ReqH & { extra(): void } & BinH }
export interface Param<T> { helpers: ReqH & T & BinH }
export interface Unplaced { helpers: ReqH & Outside & BinH }
export interface Clash { helpers: ReqH & Both }
export interface FieldStops { helpers: ReqH & FieldH & BinH }
export interface AUnion { helpers: ReqH & (BinH | Both) & StreamH }
export class Holder {
  helpers!: ReqH & BinH;
  static shared: ReqH & BinH;
  constructor(readonly given: ReqH & BinH) {}
  get got(): ReqH & BinH { return this.helpers; }
}
export namespace Fns { export type GetFn = { getParam(n: string): string } }
export type Exec = Fns.GetFn & Base & { getInput(): string[]; helpers: ReqH & BinH & { extra(): void } };
export type One = { helpers: BinH };
export type Plain = Base & { helpers: BinH; make(): BinH };
export type Wrapped = Base & ({ helpers: BinH });
export type OneOf = { helpers: BinH } | Load;
// Declared twice, the two not saying the same, which does not compile.
export interface Split { helpers: ReqH & BinH }
export interface Split { helpers: ReqH & Third }
// A type of the name a type parameter has: \`Param<T>\` means its parameter.
export interface T { getBinary(id: string): string }
export interface Third { getBinary(id: string): string }
export interface OmitLater { helpers: ReqH & Omit<BinH, 'getBinary'> & Third }
export interface PickLater { helpers: ReqH & Pick<BinH, 'stream'> & Third }
export interface OmitFirst { helpers: Omit<BinH, 'getBinary'> & Third }
export interface Grouped { helpers: ReqH & (StreamH & Third) & BinH }
export interface GroupedFirst { helpers: (StreamH & Third) & BinH }
export interface Thenish { then(cb: (v: Both) => void): void }
export interface Thenable { helpers: ReqH & Thenish; make(): ReqH & Thenish }
export interface HasMake { make(): Third }
export type MakeTwice = HasMake & { make(): BinH };
export type TwoLits = { helpers: { getBinary(id: string): string } } & { helpers: BinH };
export interface Load2 { helpers: ReqH & BinH }
export interface Load3 { helpers: BinH & ReqH }
export type Same = Load | Load2;
export type Differ = Load | Load3;
export interface HasH { helpers: Both }
export type Twice = HasH & { helpers: ReqH };
`;
const IMPORTS = `import type { AUnion, Clash, Differ, Exec, FieldStops, Grouped, GroupedFirst, LitFirst, LitMiddle, Load, MakeTwice, OmitFirst, OmitLater, One, OneOf, Param, PickLater, Plain, Same, Split, Thenable, Twice, TwoLits, Unplaced, WithLit, Wrapped } from './types.js';\nimport { Holder } from './types.js';\n`;
const REQUEST = 'src/types.ts:ReqH.request';
const BINARY = 'src/types.ts:BinH.getBinary';
const STREAM = 'src/types.ts:StreamH.stream';
const call = (from: string, to: string): string => `POTENTIAL_CALL src/use.ts:${from} -> ${to}`;

/** The calls stored from `src/use.ts`, as the graph stands. */
async function callsFromUse(dir: string): Promise<readonly string[]> {
  const dump = await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
  return dump.edges.filter((line) => line.startsWith('POTENTIAL_CALL src/use.ts:'));
}

/** One function of `src/use.ts` with one call in it, and the row the call is to, or null for no edge. */
type Case = readonly [name: string, source: string, target: string | null];

/** Indexes the cases as `src/use.ts` and requires the calls from it to be the cases' targets, no more and no fewer. */
async function expectCases(dir: string, cases: readonly Case[]): Promise<void> {
  writeFiles(dir, { 'src/types.ts': TYPES, 'src/use.ts': IMPORTS + cases.map(([, source]) => source).join('\n') + '\n' });
  await indexFull(dir);
  const expected = cases.flatMap(([name, , target]) => (target === null ? [] : [call(name, target)]));
  expect(await callsFromUse(dir)).toEqual(expected.sort());
}

describe('a call on a member typed with an intersection, or written in an object type of a type alias', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('intersection-member-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores each part of an intersection that is one name, in the order written, and the members an alias writes out', async () => {
    writeFiles(dir, {
      'src/types.ts': `export interface A { a(): void }
export interface B { b(): void }
export interface C { c(): void }
export interface Owner<T> { all: A & B & C; upToALiteral: A & B & { x(): void } & C; upToAParameter: A & T & C; made(): A & B; later: Promise<A & B>; over(): A & B; over(x: string): A & C }
export type Alias = A & { held: B & C; one: C; give(): B };
export type SaidTwice = { held: A & B } & { held: C & A & B };
// A field declared twice does not compile, and keeps what was said first with nothing of the second.
export class FieldTwice { held!: A & B; held!: C & A & B }
export interface Grouped { held: (A & B) & C; whole: (A & B); omitted: A & Omit<B, 'b'> & C }
export type AUnion = { held: B } | { held: C };
`,
    });

    await expectMemberTypes(dir, [
      'src/types.ts:Owner.all is src/types.ts:A',
      'src/types.ts:Owner.all is src/types.ts:B, part 1',
      'src/types.ts:Owner.all is src/types.ts:C, part 2',
      'src/types.ts:Owner.upToALiteral is src/types.ts:A',
      'src/types.ts:Owner.upToALiteral is src/types.ts:B, part 1',
      'src/types.ts:Owner.upToAParameter is src/types.ts:A',
      'src/types.ts:Owner.made() is src/types.ts:A',
      'src/types.ts:Owner.made() is src/types.ts:B, part 1',
      'src/types.ts:Owner.later is a promise of src/types.ts:A',
      'src/types.ts:Alias.held is src/types.ts:B',
      'src/types.ts:Alias.held is src/types.ts:C, part 1',
      'src/types.ts:Alias.one is src/types.ts:C',
      // Neither what a method of an alias returns nor a member two of its object types say is stored.
      'src/types.ts:FieldTwice.held is src/types.ts:A',
      'src/types.ts:FieldTwice.held is src/types.ts:B, part 1',
      'src/types.ts:Grouped.held is src/types.ts:A',
      'src/types.ts:Grouped.held is src/types.ts:B, part 1',
      'src/types.ts:Grouped.held is src/types.ts:C, part 2',
      'src/types.ts:Grouped.whole is src/types.ts:A',
      'src/types.ts:Grouped.whole is src/types.ts:B, part 1',
      'src/types.ts:Grouped.omitted is src/types.ts:A',
    ]);
  });

  it('follows the call to the first part that declares the method, whichever part that is', async () => {
    await expectCases(dir, [
      ['theFirst', `export function theFirst(this: Load): void { this.helpers.request('x'); }`, REQUEST],
      ['theSecond', `export function theSecond(this: Load): void { this.helpers.getBinary('x'); }`, BINARY],
      ['aboveTheSecond', `export function aboveTheSecond(this: Load): void { this.helpers.stream(); }`, STREAM],
      ['onAParameter', `export function onAParameter(l: Load): void { l.helpers.getBinary('x'); }`, BINARY],
      ['whatAMethodReturns', `export function whatAMethodReturns(l: Load): void { l.make().getBinary('x'); }`, BINARY],
      // The call of `make` itself, in the function above.
      ['whatAMethodReturns', '', 'src/types.ts:Load.make'],
      ['aFieldOfAClass', `export function aFieldOfAClass(h: Holder): void { h.helpers.getBinary('x'); }`, BINARY],
      ['aStaticField', `export function aStaticField(): void { Holder.shared.getBinary('x'); }`, BINARY],
      ['aParameterProperty', `export function aParameterProperty(h: Holder): void { h.given.getBinary('x'); }`, BINARY],
      ['aGetter', `export function aGetter(h: Holder): void { h.got.getBinary('x'); }`, BINARY],
      ['beforeALiteral', `export function beforeALiteral(w: WithLit): void { w.helpers.getBinary('x'); }`, BINARY],
      ['beforeALiteralInTheMiddle', `export function beforeALiteralInTheMiddle(w: LitMiddle): void { w.helpers.request('x'); }`, REQUEST],
      ['twoDeclareIt', `export function twoDeclareIt(c: Clash): void { c.helpers.request('x'); }`, REQUEST],
      ['inParentheses', `export function inParentheses(g: Grouped): void { g.helpers.getBinary('x'); }`, 'src/types.ts:Third.getBinary'],
      ['inParenthesesFirst', `export function inParenthesesFirst(g: GroupedFirst): void { g.helpers.getBinary('x'); }`, 'src/types.ts:Third.getBinary'],
      ['everyMemberOfAUnionSaysTheSame', `export function everyMemberOfAUnionSaysTheSame(s: Same): void { s.helpers.getBinary('x'); }`, BINARY],
      ['Node1.run', `export class Node1 { ctx!: Load; run(): void { this.ctx.helpers.getBinary('x'); } }`, BINARY],
    ]);
  });

  it('reads a member written in an object type of a type alias as an interface member is read', async () => {
    await expectCases(dir, [
      ['theWholeAlias', `export function theWholeAlias(this: One): void { this.helpers.getBinary('x'); }`, BINARY],
      ['onePart', `export function onePart(this: Plain): void { this.helpers.getBinary('x'); }`, BINARY],
      ['inParentheses', `export function inParentheses(this: Wrapped): void { this.helpers.getBinary('x'); }`, BINARY],
      ['anIntersectionInIt', `export function anIntersectionInIt(this: Exec): void { this.helpers.getBinary('x'); }`, BINARY],
      ['itsFirstPart', `export function itsFirstPart(this: Exec): void { this.helpers.request('x'); }`, REQUEST],
      ['onAParameter', `export function onAParameter(e: Exec): void { e.helpers.stream(); }`, STREAM],
      ['writtenInTheAliasFirst', `export function writtenInTheAliasFirst(t: Twice): void { t.helpers.request('x'); }`, REQUEST],
    ]);
  });

  it('stores no edge past a part that is not one name, at a field of the name, or for a method no part read declares', async () => {
    await expectCases(dir, [
      ['afterALiteral', `export function afterALiteral(w: LitMiddle): void { w.helpers.getBinary('x'); }`, null],
      ['aLiteralFirst', `export function aLiteralFirst(w: LitFirst): void { w.helpers.request('x'); }`, null],
      ['afterAnOmit', `export function afterAnOmit(o: OmitLater): void { o.helpers.getBinary('x'); }`, null],
      ['afterAPick', `export function afterAPick(o: PickLater): void { o.helpers.getBinary('x'); }`, null],
      ['anOmitFirst', `export function anOmitFirst(o: OmitFirst): void { o.helpers.getBinary('x'); }`, null],
      ['awaitedWithAThen', `export async function awaitedWithAThen(t: Thenable): Promise<void> { (await t.helpers).request('x'); }`, null],
      ['awaitedCallWithAThen', `export async function awaitedCallWithAThen(t: Thenable): Promise<void> { (await t.make()).request('x'); }`, null],
      // The call of \`make\` itself, in the function above.
      ['awaitedCallWithAThen', '', 'src/types.ts:Thenable.make'],
      ['whatAMethodOfAnAliasReturns', `export function whatAMethodOfAnAliasReturns(p: Plain): void { p.make().getBinary('x'); }`, null],
      ['aMethodAPartDeclaresFirst', `export function aMethodAPartDeclaresFirst(m: MakeTwice): void { m.make().getBinary('x'); }`, null],
      ['writtenInTwoObjectTypes', `export function writtenInTwoObjectTypes(t: TwoLits): void { t.helpers.getBinary('x'); }`, null],
      ['twoRowsOfTheNameDiffer', `export function twoRowsOfTheNameDiffer(s: Split): void { s.helpers.getBinary('x'); }`, null],
      ['theMembersOfAUnionDiffer', `export function theMembersOfAUnionDiffer(d: Differ): void { d.helpers.getBinary('x'); }`, null],
      ['afterATypeParameter', `export function afterATypeParameter(p: Param<string>): void { p.helpers.getBinary('x'); }`, null],
      ['afterAPartWithNoRow', `export function afterAPartWithNoRow(u: Unplaced): void { u.helpers.getBinary('x'); }`, null],
      ['afterAFieldOfTheName', `export function afterAFieldOfTheName(f: FieldStops): void { f.helpers.getBinary('x'); }`, null],
      ['afterAUnion', `export function afterAUnion(a: AUnion): void { a.helpers.stream(); }`, null],
      ['inAPromise', `export async function inAPromise(l: Load): Promise<void> { (await l.later).getBinary('x'); }`, null],
      ['anAliasOfAUnion', `export function anAliasOfAUnion(o: OneOf): void { o.helpers.getBinary('x'); }`, null],
      ['onlyTheParentDeclaresIt', `export function onlyTheParentDeclaresIt(t: Twice): void { t.helpers.other(); }`, null],
      ['noPartDeclaresIt', `export function noPartDeclaresIt(l: Load): void { l.helpers.getNode(); }`, null],
    ]);
  });

  it('places the call again when a part, the order of the parts, or the member an alias writes out changes', async () => {
    const base = `export interface ReqH { request(u: string): string }\nexport interface BinH { getBinary(id: string): string }\n`;
    const owner = `import type { ReqH, BinH } from './parts.js';\nexport interface Load { helpers: ReqH & BinH }\nexport type Exec = { helpers: ReqH & BinH };\n`;
    writeFiles(dir, {
      'src/parts.ts': base,
      'src/types.ts': owner,
      'src/use.ts': `import type { Exec, Load } from './types.js';\nexport function anInterface(l: Load): void { l.helpers.getBinary('x'); }\nexport function anAlias(e: Exec): void { e.helpers.getBinary('x'); }\n`,
    });
    await indexFull(dir);
    const to = (target: string): string[] => (target === '' ? [] : [call('anAlias', target), call('anInterface', target)]);
    const step = async (path: string, content: string, target: string): Promise<void> => {
      editFile(dir, path, content);
      await indexIncremental(dir);
      await expectGraphEqualsFullIndex(dir);
      expect(await callsFromUse(dir)).toEqual(to(target).sort());
    };
    const SECOND = 'src/parts.ts:BinH.getBinary';
    expect(await callsFromUse(dir)).toEqual(to(SECOND).sort());

    // The first part comes to declare the method too, and stops declaring it.
    await step('src/parts.ts', base.replace('request(u: string): string }', 'request(u: string): string; getBinary(id: string): string }'), 'src/parts.ts:ReqH.getBinary');
    await step('src/parts.ts', base, SECOND);
    // The second part stops being a type with a row, and is one again.
    await step('src/parts.ts', base.replace('export interface BinH { getBinary(id: string): string }', 'export const BinH = 1;'), '');
    await step('src/parts.ts', base, SECOND);
    // The member comes to be typed with the first part alone, with a literal between the two, and as it was.
    await step('src/types.ts', owner.replaceAll('ReqH & BinH', 'ReqH'), '');
    await step('src/types.ts', owner.replaceAll('ReqH & BinH', 'ReqH & { x(): void } & BinH'), '');
    await step('src/types.ts', owner, SECOND);
    // Both parts declare the method, and the order they are written in is turned round and back.
    const both = base.replace('request(u: string): string }', 'request(u: string): string; getBinary(id: string): string }');
    await step('src/parts.ts', both, 'src/parts.ts:ReqH.getBinary');
    await step('src/types.ts', owner.replaceAll('ReqH & BinH', 'BinH & ReqH'), SECOND);
    await step('src/types.ts', owner, 'src/parts.ts:ReqH.getBinary');
    // Every step indexes the project twice, once to compare with: the limit is one chosen for that (D200).
  }, 30_000);

  it('places the call again in a file that imports neither the owner of the member nor its parts, when the order of the parts changes', async () => {
    const owner = `import type { ReqH, BinH } from './parts.js';\nexport interface Load { helpers: ReqH & BinH }\n`;
    writeFiles(dir, {
      'src/parts.ts': `export interface ReqH { getBinary(id: string): string }\nexport interface BinH { getBinary(id: string): string }\n`,
      'src/types.ts': owner,
      'src/mid.ts': `import type { Load } from './types.js';\nexport interface Mid { load: Load }\n`,
      'src/use.ts': `import type { Mid } from './mid.js';\nexport function far(m: Mid): void { m.load.helpers.getBinary('x'); }\n`,
    });
    await indexFull(dir);
    expect(await callsFromUse(dir)).toEqual([call('far', 'src/parts.ts:ReqH.getBinary')]);

    editFile(dir, 'src/types.ts', owner.replace('ReqH & BinH', 'BinH & ReqH'));
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    expect(await callsFromUse(dir)).toEqual([call('far', 'src/parts.ts:BinH.getBinary')]);
  });
});
