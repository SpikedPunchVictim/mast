import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FILE_TOP_LEVEL } from '../../ast/types.js';
import { configFor, dumpGraph, dumpStoredRows, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A call of a constant set to a method bound to the value it was read from
// (`export const isEqual = extUri.isEqual.bind(extUri)`, called `isEqual(a, b)`):
// checker-widening, stage 8.
// ---------------------------------------------------------------------------

const TYPES = `export class Base { inherited(): void {} }
export class Tool extends Base {
  run(n: number): number { return n; }
  over(a: string): string;
  over(a: number): number;
  over(a: unknown): unknown { return a; }
  held = (): void => {};
  get got(): () => void { return () => {}; }
  static make(): Tool { return new Tool(); }
}
export class Other { run(): void {} }
export interface ITool { run(n: number): number }
export class Twin { run(): void {} }
export interface Twin { more(): void }
export interface Dual { run(): void }
export const Dual = Other;
export enum Level { Low }
export const far = new Tool();
`;
const LIB = `import { Dual, far, ITool, Level, Other, Tool, Twin } from './types.js';
import * as types from './types.js';
export const tool = new Tool();
const hidden = new Tool();
export const typed: ITool = new Tool();
export let loose = new Tool();
const other = new Other();
const either: Tool | Other = new Tool();
const nested = { tool };
const spaced = new types.Tool();
const spacedType: types.Tool = new Tool();
const both: Tool & Other = new Tool() as never;
const widened: Tool & { run(s: string): string } = new Tool() as never;
const promised: Promise<Tool> = Promise.resolve(new Tool());
const twin = new Twin();
const dual = new Dual();
const level: Level = Level.Low;

export const run = tool.run.bind(tool);
export const inherited = tool.inherited.bind(tool);
export const fromHidden = hidden.run.bind(hidden);
export const fromTyped = typed.run.bind(typed);
export const over = tool.over.bind(tool);
export const declaredLater = later.run.bind(later);
const later = new Tool();
const notExported = tool.run.bind(tool);
export function here(): void { run(1); }
export function hereHidden(): void { notExported(1); }

export const fromLoose = loose.run.bind(loose);
export const fromFar = far.run.bind(far);
export const fromEither = either.run.bind(either);
export const fromNested = nested.tool.run.bind(nested.tool);
export const fromSpaced = spaced.run.bind(spaced);
export const fromSpacedType = spacedType.run.bind(spacedType);
export const fromBoth = both.run.bind(both);
export const fromWidened = widened.run.bind(widened);
export const fromPromised = promised.run.bind(promised);
export const fromTwin = twin.run.bind(twin);
export const fromDual = dual.run.bind(dual);
export const fromLevel = level.run.bind(level);
export const typeArguments = tool.run.bind<Tool>(tool);
export const optionalBind = tool.run?.bind(tool);
export const applied = tool.run.call(tool);
export const held = tool.held.bind(tool);
export const got = tool.got.bind(tool);
export const partial = tool.run.bind(tool, 1);
export const onOther = tool.run.bind(other);
export const onNothing = tool.run.bind();
export const make = Tool.make.bind(Tool);
export const annotated: (n: number) => number = tool.run.bind(tool);
export let reassigned = tool.run.bind(tool);
export const called = tool.run.call(tool, 1);
export const quoted = tool['run'].bind(tool);
export const optional = tool?.run.bind(tool);
export const awaited = await tool.run.bind(tool);
export const missing = tool.absent.bind(tool);
export function inside(tool: Other): void { const run = tool.run.bind(tool); run(); }
`;
const USE = `import * as lib from './lib.js';
import { applied, fromBoth, fromWidened, fromDual, fromTwin, fromLevel, fromPromised, fromSpacedType, optionalBind, typeArguments } from './lib.js';
import { annotated, awaited, called, declaredLater, fromEither, fromFar, fromHidden, fromLoose, fromNested, fromSpaced, fromTyped, got, held, inherited, make, missing, onNothing, onOther, optional, over, partial, quoted, reassigned, run } from './lib.js';
export function plain(): void { run(1); }
export function fromAParent(): void { inherited(); }
export function ofAHiddenValue(): void { fromHidden(1); }
export function ofATypedValue(): void { fromTyped(1); }
export function overloaded(): void { over(1); }
export function ofAValueDeclaredLater(): void { declaredLater(1); }
export function throughANamespace(): void { lib.run(1); }
export function ofAClassMergedWithAnInterface(): void { fromTwin(); }
export function ofAnInterfaceThatIsAlsoAnotherValue(): void { fromDual(); }

export function ofALet(): void { fromLoose(1); }
export function ofAnImportedValue(): void { fromFar(1); }
export function ofAUnion(): void { fromEither(); }
export function ofAMember(): void { fromNested(1); }
export function ofANamespacedClass(): void { fromSpaced(1); }
export function ofANamespacedType(): void { fromSpacedType(1); }
export function ofAnIntersection(): void { fromBoth(1); }
export function ofAPromise(): void { fromPromised(1); }
export function ofAnEnum(): void { fromLevel(); }
export function withTypeArguments(): void { typeArguments(1); }
export function anOptionalBind(): void { optionalBind(1); }
export function calledAndNotBound(): void { applied(1); }
export function constructed(): void { new run(1); }
export function aProperty(): void { held(); }
export function anAccessor(): void { got(); }
export function withAnArgument(): void { partial(); }
export function boundToAnother(): void { onOther(1); }
export function boundToNothing(): void { onNothing(1); }
export function aStatic(): void { make(); }
export function withAnAnnotation(): void { annotated(1); }
export function aLet(): void { reassigned(1); }
export function notABind(): void { called(); }
// The method of the object type is the one this call fits, and it has no row.
export function ofAnIntersectionWithAnObjectType(): void { fromWidened('a'); }
export function aQuotedName(): void { quoted(1); }
export function anOptionalChain(): void { optional(1); }
export function anAwaitedValue(): void { awaited(1); }
export function noSuchMethod(): void { missing(); }
export function aParameterOfTheName(run: () => void): void { run(); }
export function aLocalOfTheName(): void { const run = (): void => {}; run(); }
`;
const call = (from: string, to: string): string => `POTENTIAL_CALL ${from} -> ${to}`;
const RUN = 'src/types.ts:Tool.run';

/** The calls stored from `file`, as the graph stands, without those of `new X()`. */
async function callsFrom(dir: string, file: string): Promise<readonly string[]> {
  const dump = await dumpGraph(configFor(dir), { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
  return dump.edges.filter((line) => line.startsWith(`POTENTIAL_CALL ${file}:`) && !line.endsWith(':Tool') && !line.endsWith(':Other'));
}

describe('a call of a constant set to a method bound to its own value', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('bound-constant-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores the type and the method of each constant bound that way, and of no other', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/lib.ts': LIB });
    await indexFull(dir);

    expect((await dumpStoredRows(configFor(dir))).boundConstants).toEqual([
      'exported src/lib.ts:declaredLater is run of src/types.ts:Tool@2',
      'exported src/lib.ts:fromHidden is run of src/types.ts:Tool@2',
      // `types.Tool` is `Tool` of the module `import * as types` names (L2),
      // whether the value was made with it or annotated with it.
      'exported src/lib.ts:fromSpaced is run of src/types.ts:Tool@2',
      'exported src/lib.ts:fromSpacedType is run of src/types.ts:Tool@2',
      'exported src/lib.ts:fromTwin is run of src/types.ts:Twin@13',
      'exported src/lib.ts:fromTyped is run of src/types.ts:ITool@12',
      'exported src/lib.ts:got is got of src/types.ts:Tool@2',
      'exported src/lib.ts:held is held of src/types.ts:Tool@2',
      'exported src/lib.ts:inherited is inherited of src/types.ts:Tool@2',
      'exported src/lib.ts:missing is absent of src/types.ts:Tool@2',
      'exported src/lib.ts:over is over of src/types.ts:Tool@2',
      'exported src/lib.ts:run is run of src/types.ts:Tool@2',
      'src/lib.ts:notExported is run of src/types.ts:Tool@2',
    ]);
  });

  it('follows the call to the method, on the type of the value or a type above it', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/lib.ts': LIB, 'src/use.ts': USE });
    await indexFull(dir);

    expect(await callsFrom(dir, 'src/use.ts')).toEqual(
      [
        call('src/use.ts:plain', RUN),
        call('src/use.ts:fromAParent', 'src/types.ts:Base.inherited'),
        call('src/use.ts:ofAHiddenValue', RUN),
        call('src/use.ts:ofANamespacedClass', RUN),
        call('src/use.ts:ofANamespacedType', RUN),
        call('src/use.ts:ofATypedValue', 'src/types.ts:ITool.run'),
        call('src/use.ts:overloaded', 'src/types.ts:Tool.over'),
        call('src/use.ts:ofAValueDeclaredLater', RUN),
        call('src/use.ts:throughANamespace', RUN),
        // `new Twin()` names the class, and the interface of its name is another row.
        call('src/use.ts:ofAClassMergedWithAnInterface', 'src/types.ts:Twin.run'),
        // Not right: the getter ran where the constant was bound. A getter's row is a method's, and nothing stored tells them apart.
        call('src/use.ts:anAccessor', 'src/types.ts:Tool.got'),
      ].sort(),
    );
  });

  it('follows a call written in the file of the constant, exported or not', async () => {
    writeFiles(dir, { 'src/types.ts': TYPES, 'src/lib.ts': LIB });
    await indexFull(dir);

    expect(await callsFrom(dir, 'src/lib.ts')).toEqual([
      call(`src/lib.ts:${FILE_TOP_LEVEL}`, 'src/types.ts:Dual'),
      call(`src/lib.ts:${FILE_TOP_LEVEL}`, 'src/types.ts:Twin'),
      call('src/lib.ts:here', RUN),
      call('src/lib.ts:hereHidden', RUN),
    ]);
  });

  it('reads the constant where the name is from: behind a star, and not past a name the module has', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/lib.ts': `import { Tool } from './types.js';\nconst tool = new Tool();\nexport const run = tool.run.bind(tool);\nexport const shadowed = tool.run.bind(tool);\nconst secret = tool.run.bind(tool);\nexport { secret as listed };\n`,
      'src/barrel.ts': `export * from './lib.js';\nexport const shadowed = 1;\n`,
      'src/two.ts': `export * from './lib.js';\nexport * from './same.js';\n`,
      'src/same.ts': `export const run = 1;\n`,
      'src/use.ts': `import { run, shadowed } from './barrel.js';
import { run as ofTwo } from './two.js';
import { listed, secret } from './lib.js';
export function behindAStar(): void { run(1); }
export function pastAName(): void { shadowed(1); }
export function behindTwoStars(): void { ofTwo(1); }
export function exportedInAList(): void { listed(1); }
export function notExported(): void { secret(1); }
`,
    });
    await indexFull(dir);

    expect(await callsFrom(dir, 'src/use.ts')).toEqual([call('src/use.ts:behindAStar', RUN)]);
  });

  it('resolves the caller again when the constant, the value it is bound to, or the type of that value changes', async () => {
    const files = new Map([
      ['src/types.ts', `export class Base { stop(): void {} }\nexport class Tool extends Base { run(): void {} }\nexport class Second { run(): void {} }\n`],
      ['src/star.ts', `export * from './types.js';\n`],
      ['src/lib.ts', `import { Second, Tool } from './star.js';\nconst tool = new Tool();\nexport const run = tool.run.bind(tool);\nvoid Second;\n`],
      ['src/barrel.ts', `export * from './lib.js';\n`],
      ['src/use.ts', `import { run } from './barrel.js';\nexport function chained(): void { run(); }\n`],
      // Imports the constant from its own file, and neither the class nor the barrel.
      ['src/direct.ts', `import { run } from './lib.js';\nexport function direct(): void { run(); }\n`],
      // A value typed with an interface: its file holds no edge into the interface's.
      ['src/shape.ts', `export interface Shape { draw(): void }\n`],
      ['src/shaped.ts', `import type { Shape } from './shape.js';\nconst shaped: Shape = { draw(): void {} };\nexport const draw = shaped.draw.bind(shaped);\n`],
      ['src/drawn.ts', `import { draw } from './shaped.js';\nexport function drawn(): void { draw(); }\n`],
    ]);
    writeFiles(dir, Object.fromEntries(files));
    await indexFull(dir);
    const both = (to: string | null): readonly string[] => (to === null ? [] : [call('src/direct.ts:direct', to), call('src/use.ts:chained', to)]);
    const calls = async (): Promise<readonly string[]> => [...(await callsFrom(dir, 'src/use.ts')), ...(await callsFrom(dir, 'src/direct.ts'))].filter((line) => !line.endsWith(':Second')).sort();
    expect(await calls()).toEqual(both('src/types.ts:Tool.run'));
    const DRAWN = [call('src/drawn.ts:drawn', 'src/shape.ts:Shape.draw')];
    expect(await callsFrom(dir, 'src/drawn.ts')).toEqual(DRAWN);

    const steps: readonly (readonly [string, string, string, string | null])[] = [
      // The interface's file is written again, and nothing it declares changes.
      ['src/shape.ts', 'export interface Shape', '// A shape.\nexport interface Shape', 'src/types.ts:Tool.run'],
      // Another method of the value, one a parent declares, and the first again.
      ['src/lib.ts', 'tool.run.bind(tool)', 'tool.stop.bind(tool)', 'src/types.ts:Base.stop'],
      ['src/lib.ts', 'tool.stop.bind(tool)', 'tool.run.bind(tool)', 'src/types.ts:Tool.run'],
      // The value is of another class.
      ['src/lib.ts', 'new Tool()', 'new Second()', 'src/types.ts:Second.run'],
      ['src/lib.ts', 'new Second()', 'new Tool()', 'src/types.ts:Tool.run'],
      // The constant is bound with an argument, which is another function.
      ['src/lib.ts', 'tool.run.bind(tool)', 'tool.run.bind(tool, 1)', null],
      ['src/lib.ts', 'tool.run.bind(tool, 1)', 'tool.run.bind(tool)', 'src/types.ts:Tool.run'],
      // The class no longer declares the method, and a parent does.
      ['src/types.ts', 'export class Base { stop(): void {} }\nexport class Tool extends Base { run(): void {} }', 'export class Base { stop(): void {} run(): void {} }\nexport class Tool extends Base { }', 'src/types.ts:Base.run'],
      // The method is a property of the class.
      ['src/types.ts', 'export class Tool extends Base { }', 'export class Tool extends Base { run = (): void => {}; }', null],
      ['src/types.ts', 'export class Tool extends Base { run = (): void => {}; }', 'export class Tool extends Base { run(): void {} }', 'src/types.ts:Tool.run'],
      // The class's name comes to mean another row to the constant's file, which is not written.
      ['src/star.ts', `export * from './types.js';\n`, `export * from './types.js';\nexport class Tool { run(): void {} }\n`, 'src/star.ts:Tool.run'],
      ['src/star.ts', `export class Tool { run(): void {} }\n`, '', 'src/types.ts:Tool.run'],
      // The constant is no longer exported, and is again.
      ['src/lib.ts', 'export const run = tool.run.bind(tool);', 'const run = tool.run.bind(tool);', null],
      ['src/lib.ts', 'const run = tool.run.bind(tool);', 'export const run = tool.run.bind(tool);', 'src/types.ts:Tool.run'],
      // The name is exported in a list, which is not read, and by its statement again.
      ['src/lib.ts', 'export const run = tool.run.bind(tool);', 'const run = tool.run.bind(tool);\nexport { run };', null],
      ['src/lib.ts', 'const run = tool.run.bind(tool);\nexport { run };', 'export const run = tool.run.bind(tool);', 'src/types.ts:Tool.run'],
      // The name is a function of the file.
      ['src/lib.ts', 'export const run = tool.run.bind(tool);', 'export function run(): void { void tool; }', 'src/lib.ts:run'],
      ['src/lib.ts', 'export function run(): void { void tool; }', 'export const run = tool.run.bind(tool);', 'src/types.ts:Tool.run'],
    ];
    for (const [file, from, to, expected] of steps) {
      const before = files.get(file) ?? '';
      expect(before).toContain(from);
      files.set(file, before.replace(from, to));
      editFile(dir, file, files.get(file) ?? '');
      await indexIncremental(dir);

      await expectGraphEqualsFullIndex(dir);
      expect(await calls()).toEqual(both(expected));
      expect(await callsFrom(dir, 'src/drawn.ts')).toEqual(DRAWN);
    }
    // Every step indexes the project twice, once to compare with (D200).
  }, 30_000);

  // D207: the barrel's constant hides the class behind its star, whichever of
  // the two files is stored first.
  it.each(['astar', 'star'])('reads no class behind a star of %s.ts where the barrel exports a constant of the name', async (barrel) => {
    const files = {
      'src/types.ts': `export class Tool { run(): void {} }\nexport class Second { run(): void {} }\n`,
      [`src/${barrel}.ts`]: `export * from './types.js';\nimport { Second } from './types.js';\nexport const Tool = Second;\n`,
      'src/lib.ts': `import { Tool } from './${barrel}.js';\nconst tool = new Tool();\nexport const run = tool.run.bind(tool);\nexport const exported = new Tool();\nexport class Holder { held = new Tool(); go(): void { this.held.run(); } }\n`,
      'src/use.ts': `import { exported, run } from './lib.js';\nexport function bound(): void { run(); }\nexport function onAConstant(): void { exported.run(); }\n`,
    };
    writeFiles(dir, files);
    await indexFull(dir);

    expect((await dumpStoredRows(configFor(dir))).boundConstants).toEqual([]);
    expect([...(await callsFrom(dir, 'src/use.ts')), ...(await callsFrom(dir, 'src/lib.ts'))].filter((line) => line.endsWith('.run'))).toEqual([]);

    // Both files written in one pass, the barrel losing its constant: the class is read.
    editFile(dir, `src/${barrel}.ts`, `export * from './types.js';\n`);
    editFile(dir, 'src/lib.ts', `${files['src/lib.ts']}// written again\n`);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await callsFrom(dir, 'src/use.ts')).toEqual([call('src/use.ts:bound', 'src/types.ts:Tool.run'), call('src/use.ts:onAConstant', 'src/types.ts:Tool.run')]);

    // And both again, the barrel getting it back.
    editFile(dir, `src/${barrel}.ts`, files[`src/${barrel}.ts`] ?? '');
    editFile(dir, 'src/lib.ts', files['src/lib.ts']);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
    expect(await callsFrom(dir, 'src/use.ts')).toEqual([]);
  }, 30_000);

  it('resolves a caller that had no edge when the type, or a type above it, comes to declare the method', async () => {
    const files = new Map([
      ['src/above.ts', `export interface Above { rest(): void }\n`],
      ['src/shape.ts', `import type { Above } from './above.js';\nexport interface Shape extends Above { draw(): void }\n`],
      ['src/shaped.ts', `import type { Shape } from './shape.js';\ndeclare const shaped: Shape;\nexport const erase = shaped.erase.bind(shaped);\nexport const lift = shaped.lift.bind(shaped);\n`],
      // Each calls one constant and nothing else, so neither holds an edge into another file.
      ['src/erased.ts', `import { erase } from './shaped.js';\nexport function erased(): void { erase(); }\n`],
      ['src/lifted.ts', `import { lift } from './shaped.js';\nexport function lifted(): void { lift(); }\n`],
    ]);
    writeFiles(dir, Object.fromEntries(files));
    await indexFull(dir);
    const calls = async (): Promise<readonly string[]> => [...(await callsFrom(dir, 'src/erased.ts')), ...(await callsFrom(dir, 'src/lifted.ts'))];
    expect(await calls()).toEqual([]);

    const ERASED = call('src/erased.ts:erased', 'src/shape.ts:Shape.erase');
    const steps: readonly (readonly [string, string, string, readonly string[]])[] = [
      ['src/shape.ts', 'draw(): void }', 'draw(): void; erase(): void }', [ERASED]],
      ['src/above.ts', 'rest(): void }', 'rest(): void; lift(): void }', [ERASED, call('src/lifted.ts:lifted', 'src/above.ts:Above.lift')]],
    ];
    for (const [file, from, to, expected] of steps) {
      const before = files.get(file) ?? '';
      expect(before).toContain(from);
      files.set(file, before.replace(from, to));
      editFile(dir, file, files.get(file) ?? '');
      await indexIncremental(dir);

      await expectGraphEqualsFullIndex(dir);
      expect(await calls()).toEqual(expected);
    }
  }, 30_000);
});
