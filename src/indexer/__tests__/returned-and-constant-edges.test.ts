import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { editFile, expectEdges, expectGraphEqualsFullIndex, expectMemberTypes, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on what a function returns (`make().run()`, `const t =
// make(); t.run()`), read by the return type the function declares
// (checker-widening, stage 3b of the member types).
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other extends Tool { override run(): void {} }
export class Holder { tool!: Tool; }
`;
const MAKERS = `import { Holder, Other, Tool } from './types.js';
export function make(): Tool { return new Tool(); }
export async function later(): Promise<Tool> { return new Tool(); }
export const arrow = (): Tool => new Tool();
export const laterArrow = async (): Promise<Tool> => new Tool();
export const expression = function (): Tool { return new Tool(); };
export function holder(): Holder { return new Holder(); }
export function inferred() { return new Tool(); }
export function either(): Tool | Other { return new Tool(); }
export function many(): Tool[] { return []; }
export function generic<T>(x: T): T { return x; }
export function guard(x: unknown): x is Tool { return true; }
export function over(a: string): Other;
export function over(a: number): Other;
export function over(a: unknown): Tool { return new Other(); }
export function split(a: string): Tool;
export function split(a: number): Other;
export function split(a: unknown): Tool { return new Tool(); }
`;
const RUN = 'src/types.ts:Tool.run';
const MAKER_CALLS = [
  'POTENTIAL_CALL src/makers.ts:arrow -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:either -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:expression -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:holder -> src/types.ts:Holder',
  'POTENTIAL_CALL src/makers.ts:inferred -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:later -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:laterArrow -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:make -> src/types.ts:Tool',
  'POTENTIAL_CALL src/makers.ts:over -> src/types.ts:Other',
  'POTENTIAL_CALL src/makers.ts:split -> src/types.ts:Tool',
];

describe('a call on what a function returns', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('returned-and-constant-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores what calling each function returns, for the forms that name one type', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/makers.ts': MAKERS });

    await expectMemberTypes(dir, [
      // What the call is given, which only the caller says (stage 6 of the member types).
      'src/makers.ts:generic() is argument 0 itself',
      'src/makers.ts:arrow() is src/types.ts:Tool',
      'src/makers.ts:expression() is src/types.ts:Tool',
      'src/makers.ts:holder() is src/types.ts:Holder',
      'src/makers.ts:later() is a promise of src/types.ts:Tool',
      'src/makers.ts:laterArrow() is a promise of src/types.ts:Tool',
      'src/makers.ts:make() is src/types.ts:Tool',
      'src/makers.ts:over() is src/types.ts:Other',
      'src/types.ts:Holder.tool is src/types.ts:Tool',
    ]);
  });

  it('follows a call of a function by the return type it declares', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': MAKERS,
      'src/use.ts': `import { arrow, holder, later, make, over } from './makers.js';
import { Tool } from './types.js';
function local(): Tool { return new Tool(); }
export function direct(): void { make().run(); }
export function ofAnArrow(): void { arrow().run(); }
export function ofTheFile(): void { local().run(); }
export async function awaited(): Promise<void> { (await later()).run(); }
export function thenAField(): void { holder().tool.run(); }
export function aConstant(): void { const t = make(); t.run(); }
export async function anAwaitedConstant(): Promise<void> { const t = await later(); t.run(); }
export function destructured(): void { const { tool } = holder(); tool.run(); }
export function bySignatures(): void { over('a').run(); }
`,
    });

    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/use.ts:aConstant -> src/makers.ts:make',
        'POTENTIAL_CALL src/use.ts:aConstant -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:anAwaitedConstant -> src/makers.ts:later',
        'POTENTIAL_CALL src/use.ts:anAwaitedConstant -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:awaited -> src/makers.ts:later',
        'POTENTIAL_CALL src/use.ts:awaited -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:bySignatures -> src/makers.ts:over',
        'POTENTIAL_CALL src/use.ts:bySignatures -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:destructured -> src/makers.ts:holder',
        'POTENTIAL_CALL src/use.ts:destructured -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:direct -> src/makers.ts:make',
        'POTENTIAL_CALL src/use.ts:direct -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:local -> src/types.ts:Tool',
        'POTENTIAL_CALL src/use.ts:ofAnArrow -> src/makers.ts:arrow',
        'POTENTIAL_CALL src/use.ts:ofAnArrow -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:ofTheFile -> src/use.ts:local',
        'POTENTIAL_CALL src/use.ts:ofTheFile -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:thenAField -> src/makers.ts:holder',
        'POTENTIAL_CALL src/use.ts:thenAField -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the function does not say one type, or the name is not the function', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': MAKERS,
      'src/use.ts': `import { either, generic, guard, inferred, later, make, many, split } from './makers.js';
import { Tool } from './types.js';
export function notSaid(): void { inferred().run(); }
export function aUnion(): void { either().run(); }
export function anArray(): void { many().run(); }
export function aTypeParameter(t: Tool): void { generic(t).run(); }
export function aPredicate(t: unknown): void { guard(t).run(); }
export function twoSignatures(): void { split('a').run(); }
export function notAwaited(): void { later().run(); }
export function aParameter(make: () => Tool): void { make().run(); }
export function aLocal(): void { const make = (): { run(): void } => ({ run() {} }); make().run(); }
export function calledTwice(): void { make()().run(); }
`,
    });

    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/use.ts:aPredicate -> src/makers.ts:guard',
        'POTENTIAL_CALL src/use.ts:aTypeParameter -> src/makers.ts:generic',
        'POTENTIAL_CALL src/use.ts:aUnion -> src/makers.ts:either',
        'POTENTIAL_CALL src/use.ts:anArray -> src/makers.ts:many',
        'POTENTIAL_CALL src/use.ts:calledTwice -> src/makers.ts:make',
        'POTENTIAL_CALL src/use.ts:notAwaited -> src/makers.ts:later',
        'POTENTIAL_CALL src/use.ts:notSaid -> src/makers.ts:inferred',
        'POTENTIAL_CALL src/use.ts:twoSignatures -> src/makers.ts:split',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('places the call again when the function says it returns another type', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': `import { Tool } from './types.js';\nexport function make(): Tool { return new Tool(); }\n`,
      'src/a-use.ts': `import { make } from './makers.js';\nexport function before(): void { make().run(); }\n`,
      'src/z-use.ts': `import { make } from './makers.js';\nexport function after(): void { const t = make(); t.run(); }\n`,
    });
    await indexFull(dir);

    editFile(dir, 'src/makers.ts', `import { Other } from './types.js';\nexport function make(): Other { return new Other(); }\n`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/a-use.ts:before -> src/makers.ts:make',
        'POTENTIAL_CALL src/a-use.ts:before -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/makers.ts:make -> src/types.ts:Other',
        'POTENTIAL_CALL src/z-use.ts:after -> src/makers.ts:make',
        'POTENTIAL_CALL src/z-use.ts:after -> src/types.ts:Other.run',
      ],
      ['POTENTIAL_CALL'],
    );

    // The type's file is written again, the function's is not.
    editFile(dir, 'src/types.ts', TYPES + 'export function unrelated(): void {}\n');
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);

    editFile(dir, 'src/makers.ts', `import { Other } from './types.js';\nexport function make() { return new Other(); }\n`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });
});

// ---------------------------------------------------------------------------
// A method called on a constant another file exports (`Container.get()` where
// `export const Container = new ContainerClass()`). The constant has no row:
// what it is declared to be is stored for its file and name.
// ---------------------------------------------------------------------------

const CONSTANTS = `import { Holder, Other, Tool } from './types.js';
import { make } from './makers.js';
export const made = new Tool();
export const typed: Tool = new Other();
export const holder = new Holder();
export const fromACall = make();
export const either: Tool | Other = new Tool();
export const cast = new Other() as Tool;
export const later: Promise<Tool> = Promise.resolve(new Tool());
export let reassigned = new Tool();
const hidden = new Tool();
export { hidden as shown };
`;
describe('a call on a constant another file exports', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('returned-and-constant-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the constant by its annotation, or by the `new` it is set to', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': MAKERS,
      'src/constants.ts': CONSTANTS,
      'src/barrel.ts': `export * from './constants.js';\n`,
      'src/use.ts': `import { holder, made, typed, made as renamed } from './constants.js';
import { made as throughAStar } from './barrel.js';
export function constructed(): void { made.run(); }
export function annotated(): void { typed.run(); }
export function aMember(): void { holder.tool.run(); }
export function underAnotherName(): void { renamed.run(); }
export function behindAStar(): void { throughAStar.run(); }
export function aLocalOfIt(): void { const t = made; t.run(); }
export function destructured(): void { const { tool } = holder; tool.run(); }
`,
    });

    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/use.ts:aLocalOfIt -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:aMember -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:annotated -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:behindAStar -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:constructed -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:destructured -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:underAnotherName -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the constant does not say one type, or the name may be something else', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': MAKERS,
      'src/constants.ts': CONSTANTS,
      'src/other.ts': `import { Other } from './types.js';\nexport const made = new Other();\n`,
      'src/two-stars.ts': `export * from './constants.js';\nexport * from './other.js';\n`,
      'src/by-name.ts': `export { made } from './constants.js';\n`,
      'src/own.ts': `export * from './constants.js';\nexport function made(): void {}\n`,
      'src/use.ts': `import { cast, either, fromACall, later, reassigned, shown } from './constants.js';
import { made as ambiguous } from './two-stars.js';
import { made as reExported } from './by-name.js';
import { made as declaredInFront } from './own.js';
import { made } from './constants.js';
import type { Other } from './types.js';
export function aCallValue(): void { fromACall.run(); }
export function aUnion(): void { either.run(); }
export function aCast(): void { cast.run(); }
export function aPromise(): void { later.run(); }
export function notAConstant(): void { reassigned.run(); }
export function exportedInAList(): void { shown.run(); }
export function twoBehindStars(): void { ambiguous.run(); }
export function reExportedByName(): void { reExported.run(); }
export function aDeclarationInFront(): void { declaredInFront.run(); }
export function aParameter(made: Other): void { made.run(); }
export function noSuchMethod(): void { made.absent(); }
`,
    });

    await expectEdges(
      dir,
      [
        ...MAKER_CALLS,
        'POTENTIAL_CALL src/use.ts:aParameter -> src/types.ts:Other.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('places the call again when the constant, or the type it names, changes', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/constants.ts': `import { Tool } from './types.js';\nexport const made = new Tool();\n`,
      'src/barrel.ts': `export * from './constants.js';\n`,
      'src/a-use.ts': `import { made } from './constants.js';\nexport function direct(): void { made.run(); }\n`,
      'src/z-use.ts': `import { made } from './barrel.js';\nexport function behindAStar(): void { made.run(); }\n`,
    });
    await indexFull(dir);

    // Another type.
    editFile(dir, 'src/constants.ts', `import { Other } from './types.js';\nexport const made = new Other();\n`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);

    // No type at all, and then one again.
    editFile(dir, 'src/constants.ts', `import { Other } from './types.js';\nexport const made = [new Other()];\n`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    editFile(dir, 'src/constants.ts', `import { Tool } from './types.js';\nexport const made: Tool = new Tool();\n`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);

    // The type goes and comes back, with the constant's file not written.
    editFile(dir, 'src/types.ts', `export class Other { run(): void {} }\n`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    editFile(dir, 'src/types.ts', TYPES);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);

    // The type's file is written again and exports what it did: the row the
    // constant's type pointed at is a new one.
    editFile(dir, 'src/types.ts', TYPES + 'export function unrelated(): void {}\n');
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/a-use.ts:direct -> ' + RUN,
        'POTENTIAL_CALL src/z-use.ts:behindAStar -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
    // Every step indexes the project twice, once to compare with. The default limit of 5 s is one
    // this passes alone and not beside the rest of the suite on a loaded machine (D200).
  }, 30_000);

  it('reads the constant\'s type again when the name it is written with comes to mean another', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/names.ts': `export { Tool as Named } from './types.js';\n`,
      'src/constants.ts': `import { Named } from './names.js';\nexport const made: Named = new Named();\n`,
      'src/use.ts': `import { made } from './constants.js';\nexport function direct(): void { made.run(); }\n`,
    });
    await indexFull(dir);

    editFile(dir, 'src/names.ts', `export { Other as Named } from './types.js';\n`);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:direct -> src/types.ts:Other.run'], ['POTENTIAL_CALL']);
  });

  // Each barrel declares `made` or `make` itself, in a form that gets no row,
  // in front of an `export *` of a file that exports a typed one. The name is
  // the barrel's own, and what is behind the star is not it (D189).
  const IN_FRONT: readonly (readonly [string, string])[] = [
    ['a constant set to a call', `import { make } from './makers.js';\nexport const made = make();\n`],
    ['a let', `import { make } from './makers.js';\nexport let made = make();\n`],
    ['a destructured constant', `export const { made } = { made: { run(): void {} } };\n`],
    ['an array pattern', `export const [made] = [{ run(): void {} }];\n`],
    ['a declared constant', `export declare const made: any;\n`],
    ['a local exported in a list', `const x = { run(): void {} };\nexport { x as made };\n`],
    ['a cast', `import { Other } from './types.js';\nexport const made = new Other() as Other;\n`],
    ['a namespace of a module', `export * as made from './types.js';\n`],
    ['an object', `export const made = { run(): void {} };\n`],
    ['an interface', `export interface made { run(): void }\n`],
    ['a constant of a type with no row', `import type { Missing } from 'no-such-package';\nexport const made: Missing = null as never;\n`],
    ['an import exported in a list', `import { unrelated } from './empty.js';\nexport { unrelated as made };\n`],
    ['a namespace', `export namespace made { export function run(): void {} }\n`],
    ['a function that is the result of a call', `declare function wrap<T>(f: T): T;\nexport const make = wrap(() => ({ run(): void {} }));\n`],
  ];

  it.each(IN_FRONT)('does not look behind a star for a name the barrel declares itself: %s', async (_form, own) => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': `import { Tool } from './types.js';\nexport function make(): Tool { return new Tool(); }\n`,
      'src/constants.ts': `import { Tool } from './types.js';\nexport const made = new Tool();\n`,
      'src/barrel.ts': `export * from './constants.js';\nexport * from './makers.js';\n${own}`,
      'src/empty.ts': `export const unrelated = { run(): void {} };\n`,
      'src/top.ts': `export * from './barrel.js';\n`,
      'src/use.ts': `import { made, make } from './barrel.js';
import { made as deeper, make as deeperMake } from './top.js';
export function direct(): void { made.run(); }
export function nested(): void { deeper.run(); }
export function returned(): void { make().run(); }
export function nestedReturned(): void { deeperMake().run(); }
`,
    });

    await indexFull(dir);

    const isMake = own.includes('const make');
    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/makers.ts:make -> src/types.ts:Tool',
        ...(isMake
          ? ['POTENTIAL_CALL src/use.ts:direct -> ' + RUN, 'POTENTIAL_CALL src/use.ts:nested -> ' + RUN]
          : ['POTENTIAL_CALL src/use.ts:nestedReturned -> src/makers.ts:make', 'POTENTIAL_CALL src/use.ts:nestedReturned -> ' + RUN, 'POTENTIAL_CALL src/use.ts:returned -> src/makers.ts:make', 'POTENTIAL_CALL src/use.ts:returned -> ' + RUN]),
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads a `using` declaration as the local it is', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': `import { Tool } from './types.js';\nexport function make(): Tool { return new Tool(); }\n`,
      'src/constants.ts': `import { Tool } from './types.js';\nexport const made = new Tool();\n`,
      'src/use.ts': `import { made } from './constants.js';
import { make } from './makers.js';
export function shadowed(): void { using made = { run(): void {}, [Symbol.dispose](): void {} }; made.run(); }
export async function awaited(): Promise<void> { await using made = { run(): void {}, async [Symbol.asyncDispose](): Promise<void> {} }; made.run(); }
export function aFunction(): void { using make = Object.assign(() => ({ run(): void {} }), { [Symbol.dispose](): void {} }); make().run(); }
`,
    });

    await indexFull(dir);

    await expectEdges(dir, ['POTENTIAL_CALL src/makers.ts:make -> src/types.ts:Tool'], ['POTENTIAL_CALL']);
  });

  // The reader imports from a barrel, and which file's constant that is
  // changes with no constant's own declaration changing (D190).
  const STARS: Record<string, string> = {
    'src/types.ts': TYPES,
    'src/constants.ts': `import { Tool } from './types.js';\nexport const made = new Tool();\n`,
    'src/other.ts': `import { Other } from './types.js';\nexport const made = new Other();\n`,
    'src/empty.ts': `export const unrelated = 1;\n`,
    'src/middle.ts': `export * from './constants.js';\n`,
    'src/a-use.ts': `import { made } from './barrel.js';\nexport function early(): void { made.run(); }\n`,
    'src/z-use.ts': `import { made } from './barrel.js';\nexport function late(): void { made.run(); }\n`,
  };
  const STAR_STEPS: readonly (readonly [string, string, readonly (readonly [string, string | null])[]])[] = [
    ['the barrel drops its star', `export * from './constants.js';\n`, [['src/barrel.ts', `export {};\n`]]],
    ['the barrel gains a star', `export {};\n`, [['src/barrel.ts', `export * from './constants.js';\n`]]],
    ['the barrel stars another file', `export * from './constants.js';\n`, [['src/barrel.ts', `export * from './other.js';\n`]]],
    ['the barrel gains a second star with the name', `export * from './constants.js';\n`, [['src/barrel.ts', `export * from './constants.js';\nexport * from './other.js';\n`]]],
    ['the barrel drops the second star with the name', `export * from './constants.js';\nexport * from './other.js';\n`, [['src/barrel.ts', `export * from './constants.js';\n`]]],
    ['the second star\'s file is deleted', `export * from './constants.js';\nexport * from './other.js';\n`, [['src/other.ts', null]]],
    ['the constant\'s file is deleted', `export * from './constants.js';\n`, [['src/constants.ts', null]]],
    ['the middle file of a nested star is deleted', `export * from './middle.js';\n`, [['src/middle.ts', null]]],
    ['the middle file drops its star', `export * from './middle.js';\n`, [['src/middle.ts', `export {};\n`]]],
    ['the middle file stars another file', `export * from './middle.js';\n`, [['src/middle.ts', `export * from './other.js';\n`]]],
    ['the barrel comes to declare the name in a form with no type', `export * from './constants.js';\n`, [['src/barrel.ts', `export * from './constants.js';\nexport const made = { run(): void {} };\n`]]],
    ['the barrel stops declaring the name', `export * from './constants.js';\nexport const made = { run(): void {} };\n`, [['src/barrel.ts', `export * from './constants.js';\n`]]],
  ];

  it.each(STAR_STEPS)('places the call again when %s', async (_step, barrel, edits) => {
    writeFiles(dir, { ...STARS, 'src/barrel.ts': barrel });
    await indexFull(dir);

    for (const [path, content] of edits) {
      if (content === null) rmSync(join(dir, path));
      else editFile(dir, path, content);
    }
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });

  // Forms the first tests left out, each of which one line of the reading
  // decides (the review's surviving mutants).
  it('reads the further forms of a function and of a constant', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/makers.ts': `import { Other, Tool } from './types.js';
export function* generated(): Tool { yield 1; }
export var assigned = (): Tool => new Tool();
export const annotated: () => Other = (): Tool => new Other();
export function sometimesLater(a: string): Tool;
export function sometimesLater(a: number): Promise<Tool>;
export function sometimesLater(a: unknown): any { return a; }
export function twin(a: string): Other;
export function twin(a: number): Other;
export function twin(a: unknown): Tool { return new Other(); }
export interface twin { x: 1 }
`,
      'src/constants.ts': `import { Tool } from './types.js';
export const made = new Tool();
export interface withAType { extra(): void }
export const withAType: Tool = new Tool();
`,
      'src/script.js': `import { Tool } from './types.js';\nexport const scripted = new Tool();\n`,
      'src/private.ts': `import { Other } from './types.js';\nexport * from './constants.js';\nconst made = new Other();\nexport default made;\n`,
      'src/middle.ts': `export * from './constants.js';\n`,
      'src/top.ts': `export * from './middle.js';\n`,
      'src/use.ts': `import { annotated, assigned, generated, sometimesLater, twin } from './makers.js';
import { withAType } from './constants.js';
import { scripted } from './script.js';
import { made as behindAPrivateOne } from './private.js';
import { made as twoStarsDeep } from './top.js';
import type { withAType as TypeBehindAStar } from './middle.js';
export function aGenerator(): void { generated().run(); }
export function aVar(): void { assigned().run(); }
export function anAnnotatedFunction(): void { annotated().run(); }
export function awaitedByOneOverload(): void { sometimesLater('a').run(); }
export async function awaitedByOneOverloadAwaited(): Promise<void> { (await sometimesLater(1)).run(); }
export function overloadsBesideAnInterface(): void { twin('a').run(); }
export function aConstantThatIsATypeToo(): void { withAType.run(); }
export function inJavaScript(): void { scripted.run(); }
export function notExportedInFront(): void { behindAPrivateOne.run(); }
export function nestedStars(): void { twoStarsDeep.run(); }
export function theTypeOfTheName(x: TypeBehindAStar): void { x.extra(); }
`,
    });

    await indexFull(dir);

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/makers.ts:annotated -> src/types.ts:Other',
        'POTENTIAL_CALL src/makers.ts:assigned -> src/types.ts:Tool',
        'POTENTIAL_CALL src/makers.ts:twin -> src/types.ts:Other',
        'POTENTIAL_CALL src/use.ts:aGenerator -> src/makers.ts:generated',
        'POTENTIAL_CALL src/use.ts:aGenerator -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:aVar -> src/makers.ts:assigned',
        'POTENTIAL_CALL src/use.ts:aVar -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:anAnnotatedFunction -> src/makers.ts:annotated',
        'POTENTIAL_CALL src/use.ts:awaitedByOneOverload -> src/makers.ts:sometimesLater',
        'POTENTIAL_CALL src/use.ts:awaitedByOneOverloadAwaited -> src/makers.ts:sometimesLater',
        'POTENTIAL_CALL src/use.ts:nestedStars -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:notExportedInFront -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:overloadsBesideAnInterface -> src/makers.ts:twin',
        'POTENTIAL_CALL src/use.ts:overloadsBesideAnInterface -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:theTypeOfTheName -> src/constants.ts:withAType.extra',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('places the call again when the constant comes to be a class of the same name in another file', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/types2.ts': `export class Tool { run(): void {} }\n`,
      'src/constants.ts': `import { Tool } from './types.js';\nexport const made = new Tool();\n`,
      'src/a-use.ts': `import { made } from './constants.js';\nexport function early(): void { made.run(); }\n`,
      'src/z-use.ts': `import { made } from './constants.js';\nexport function late(): void { made.run(); }\n`,
    });
    await indexFull(dir);

    editFile(dir, 'src/constants.ts', `import { Tool } from './types2.js';\nexport const made = new Tool();\n`);
    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/a-use.ts:early -> src/types2.ts:Tool.run', 'POTENTIAL_CALL src/z-use.ts:late -> src/types2.ts:Tool.run'],
      ['POTENTIAL_CALL'],
    );
  });
});
