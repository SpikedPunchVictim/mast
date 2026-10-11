const TOOL = `export class Tool { run(): void {} }\nexport class Other { run(): void {} }\n`;
const mk = (body, imports = `import { Tool, Other } from './tool.js';`) => `${imports}\nexport class Maker { ${body} }\nexport type Keep = Tool | Other;\n`;
const MAKE = 'make(): Tool { return new Tool(); }';
const SUB = `import { Maker } from './maker.js';\nimport { Tool } from './tool.js';\nexport class Sub extends Maker { own(): Tool { return new Tool(); } }\n`;
const USE = `import type { Maker } from './maker.js';\nimport type { Sub } from './sub.js';
export function onParam(m: Maker): void { m.make().run(); }
export async function onAwait(m: Maker): Promise<void> { (await m.make()).run(); }
export function onSub(s: Sub): void { s.make().run(); }
export function selfSub(s: Sub): void { s.self().own().run(); }
export function selfMaker(m: Maker): void { m.self().make().run(); }
export async function selfLater(s: Sub): Promise<void> { (await s.self()).own().run(); }
export function stat(): void { Maker.create().make().run(); }
export function read(m: Maker): void { m.make.run(); }
export async function ready(m: Maker): Promise<void> { (await m.ready).run(); }
export function readyNow(m: Maker): void { m.ready.run(); }
`;
const SELF = 'self(): this { return this; }';
const full = (make = MAKE, rest = `${SELF} static create(): Maker { return new Maker(); } ready!: Promise<Tool>;`) => mk(`${make} ${rest}`);
const raw = {
  retChange: { files: { m: full() }, steps: [{ m: full('make(): Other { return new Other(); }') }, { m: full() }] },
  retRemoved: { files: { m: full() }, steps: [{ m: full('make() { return new Tool(); }') }, { m: full() }] },
  overloadAdded: { files: { m: full() }, steps: [{ m: full('make(a?: string): Tool; make(a: number): Other; make(a?: unknown): unknown { return new Tool(); }') }, { m: full('make(a?: string): Tool; make(a: number): Tool; make(a?: unknown): unknown { return new Tool(); }') }, { m: full() }] },
  overloadFromDiffer: { files: { m: full('make(a?: string): Tool; make(a: number): Other; make(a?: unknown): unknown { return new Tool(); }') }, steps: [{ m: full() }] },
  toFieldAndBack: { files: { m: full() }, steps: [{ m: full('make!: () => Tool;') }, { m: full() }] },
  toTypedFieldAndBack: { files: { m: full() }, steps: [{ m: full('make!: Tool;') }, { m: full() }] },
  toGetterAndBack: { files: { m: full() }, steps: [{ m: full('get make(): Tool { return new Tool(); }') }, { m: full() }] },
  promiseAdded: { files: { m: full() }, steps: [{ m: full('make(): Promise<Tool> { return null!; }') }, { m: full() }] },
  promiseRemoved: { files: { m: full('make(): Promise<Tool> { return null!; }') }, steps: [{ m: full() }] },
  thisToName: { files: { m: full() }, steps: [{ m: full(MAKE, `self(): Maker { return this; } static create(): Maker { return new Maker(); } ready!: Promise<Tool>;`) }, { m: full() }] },
  nameToThis: { files: { m: full(MAKE, `self(): Maker { return this; } static create(): Maker { return new Maker(); } ready!: Promise<Tool>;`) }, steps: [{ m: full() }] },
  thisToPromiseThis: { files: { m: full() }, steps: [{ m: full(MAKE, `self(): Promise<this> { return null!; } static create(): Maker { return new Maker(); } ready!: Promise<Tool>;`) }, { m: full() }] },
  thisToPromiseName: { files: { m: full(MAKE, `self(): Promise<Maker> { return null!; }`) }, steps: [{ m: full(MAKE, `self(): Promise<this> { return null!; }`) }, { m: full(MAKE, `self(): Maker { return null!; }`) }, { m: full(MAKE, `self(): this { return null!; }`) }] },
  readyChanges: { files: { m: full() }, steps: [{ m: full(MAKE, `${SELF} ready!: Tool;`) }, { m: full(MAKE, `${SELF} ready!: Promise<Other>;`) }, { m: full() }] },
  staticToInstance: { files: { m: full() }, steps: [{ m: full(MAKE, `${SELF} create(): Maker { return new Maker(); }`) }, { m: full() }] },
  toolFileRenamed: { files: { m: full() }, steps: [{ 'src/tool.ts': null, 'src/tool2.ts': TOOL, m: full().replace('./tool.js', './tool2.js'), 'src/sub.ts': SUB.replace('./tool.js', './tool2.js') }, { 'src/tool2.ts': null, 'src/tool.ts': TOOL, m: full(), 'src/sub.ts': SUB }] },
  toolFileDeleted: { files: { m: full() }, steps: [{ 'src/tool.ts': null }, { 'src/tool.ts': TOOL }] },
  toolFileMovedOnly: { files: { m: full() }, steps: [{ 'src/tool.ts': null, 'src/tool/index.ts': TOOL }, { 'src/tool/index.ts': null, 'src/tool.ts': TOOL }] },
  toolRenamedInFile: { files: { m: full() }, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }] },
  toolBecomesAlias: { files: { m: full() }, steps: [{ 'src/tool.ts': `export class Other { run(): void {} }\nexport type Tool = Other;\n` }, { 'src/tool.ts': `export class Other { run(): void {} }\nexport function Tool(): void {}\n` }, { 'src/tool.ts': `export class Other { run(): void {} }\nexport interface Tool { run(): void }\n` }, { 'src/tool.ts': TOOL }] },
  toolRunMovesUp: { files: { m: full() }, steps: [{ 'src/tool.ts': `import { TB } from './tb.js';\nexport class Tool extends TB { }\nexport class Other { run(): void {} }\n`, 'src/tb.ts': `export class TB { run(): void {} }\n` }, { 'src/tb.ts': `export class TB { run2(): void {} }\n` }, { 'src/tb.ts': `export class TB { run!: () => void; }\n` }, { 'src/tool.ts': TOOL, 'src/tb.ts': null }] },
  parentChanges: { files: { m: full(), 'src/maker2.ts': mk('make(): Other { return new Other(); } self(): this { return this; }').replace('class Maker', 'class Maker2').replace('export type Keep = Tool | Other;', '') }, steps: [{ 'src/sub.ts': SUB.replace("import { Maker } from './maker.js'", "import { Maker2 as Maker } from './maker2.js'") }, { 'src/sub.ts': SUB.replace('extends Maker', '') }, { 'src/sub.ts': SUB }] },
  methodMovesToBase: { files: { m: full() }, steps: [{ m: `import { Tool, Other } from './tool.js';\nimport { Base } from './base.js';\nexport class Maker extends Base { static create(): Maker { return new Maker(); } }\nexport type Keep = Tool | Other;\n`, 'src/base.ts': `import { Tool } from './tool.js';\nexport class Base { ${MAKE} ${SELF} ready!: Promise<Tool>; }\n` }, { 'src/base.ts': `import { Other } from './tool.js';\nexport class Base { make(): Other { return new Other(); } self(): Base { return this; } ready!: Other; }\n` }, { 'src/base.ts': `export class Base { }\n` }, { m: full(), 'src/base.ts': null }] },
  midInserted: { files: { m: full() }, steps: [{ 'src/sub.ts': `import { Mid } from './mid.js';\nimport { Tool } from './tool.js';\nexport class Sub extends Mid { own(): Tool { return new Tool(); } }\n`, 'src/mid.ts': `import { Maker } from './maker.js';\nimport { Other } from './tool.js';\nexport class Mid extends Maker { make(): Other { return new Other(); } }\n` }, { 'src/mid.ts': `import { Maker } from './maker.js';\nexport class Mid extends Maker { make() { return null!; } self(): any { return this; } }\n` }, { 'src/mid.ts': `import { Maker } from './maker.js';\nexport class Mid extends Maker { }\n` }, { 'src/mid.ts': `export class Mid { }\n` }, { 'src/sub.ts': SUB, 'src/mid.ts': null }] },
  subOverrides: { files: { m: full() }, steps: [{ 'src/sub.ts': SUB.replace('own()', 'make() { return null!; } own()') }, { 'src/sub.ts': SUB.replace('own()', 'self(): Sub { return this; } own()') }, { 'src/sub.ts': SUB.replace('own(): Tool { return new Tool(); }', '') }, { 'src/sub.ts': SUB }] },
  barrelRepointed: { files: { m: full(MAKE, `${SELF} ready!: Promise<Tool>;`).replace('./tool.js', './barrel.js'), 'src/barrel.ts': `export { Tool, Other } from './tool.js';\n` }, steps: [{ 'src/barrel.ts': `export { Other as Tool, Other } from './tool.js';\n` }, { 'src/barrel.ts': `export * from './tool.js';\n` }, { 'src/barrel.ts': `export * from './tool3.js';\n`, 'src/tool3.ts': TOOL.replace('run(): void {} }\nexport class Other', 'run2(): void {} }\nexport class Other') }, { 'src/barrel.ts': `export { Other } from './tool.js';\n` }, { 'src/barrel.ts': `export { Tool, Other } from './tool.js';\n` }] },
  twoHop: { files: { m: full(), 'src/holder.ts': `import { Maker } from './maker.js';\nexport class Holder { maker(): Maker { return new Maker(); } later(): Promise<Maker> { return null!; } }\n`, 'src/use2.ts': `import type { Holder } from './holder.js';\nexport function two(h: Holder): void { h.maker().make().run(); }\nexport async function three(h: Holder): Promise<void> { (await h.later()).self().make().run(); }\n` }, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }, { m: full('make(): Promise<Tool> { return null!; }') }, { 'src/holder.ts': `import { Maker } from './maker.js';\nexport class Holder { maker(): Maker | string { return new Maker(); } later(): Maker { return null!; } }\n` }, { m: full() }, { 'src/maker.ts': null }, { m: full() }] },
  mergedInterfaceAdded: { files: { m: `import { Tool, Other } from './tool.js';\nexport interface Maker { make(): Tool; self(): this; ready: Promise<Tool>; }\nexport type Keep = Tool | Other;\n` }, steps: [{ m: `import { Tool, Other } from './tool.js';\nexport interface Maker { make(): Tool; self(): this; ready: Promise<Tool>; }\nexport interface Maker { make(a: number): Other; }\nexport type Keep = Tool | Other;\n` }, { m: `import { Tool, Other } from './tool.js';\nexport interface Maker { make(): Tool; self(): this; ready: Promise<Tool>; }\nexport type Keep = Tool | Other;\n` }] },
  makerDeletedAndBack: { files: { m: full() }, steps: [{ 'src/maker.ts': null }, { m: full() }] },
  makerCreatedLate: { files: { m: null }, steps: [{ m: full() }] },
  toolCreatedLate: { files: { m: full(), 'src/tool.ts': null }, steps: [{ 'src/tool.ts': TOOL }] },
  callerEdited: { files: { m: full() }, steps: [{ USE: USE.replace('m.make().run();', 'm.make();') }, { USE }] },
  subFileRenamed: { files: { m: full() }, steps: [{ 'src/sub.ts': null, 'src/sub2.ts': SUB, USE: USE.replace('./sub.js', './sub2.js') }, { 'src/sub2.ts': null, 'src/sub.ts': SUB, USE }] },
  jsToTs: { files: { m: null, 'src/maker.js': `import { Tool } from './tool.js';\nexport class Maker { make() { return new Tool(); } }\n` }, steps: [{ 'src/maker.js': null, m: full() }, { m: null, 'src/maker.js': `import { Tool } from './tool.js';\nexport class Maker { make() { return new Tool(); } }\n` }] },
};
export const scenarios = {};
for (const [name, sc] of Object.entries(raw)) {
  for (const caller of ['a-use', 'z-use']) {
    const fix = (files) => Object.fromEntries(Object.entries(files).map(([k, v]) => [k === 'm' ? 'src/maker.ts' : k === 'USE' ? `src/${caller}.ts` : k, v]));
    scenarios[`${name}_${caller}`] = { files: fix({ 'src/tool.ts': TOOL, 'src/sub.ts': SUB, USE, ...sc.files }), steps: sc.steps.map(fix) };
  }
}
