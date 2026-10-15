const TOOL = `export class Base { inherited(): void {} }
export class Tool extends Base { run(): void {} }
export class Other { run(): void {} inherited(): void {} }
`;
const HOLDER = `import { Tool } from './tool';
export class Holder { tool: Tool = new Tool(); }
`;
const USE = `import type { Holder } from './holder';
export function use(h: Holder): void { h.tool.run(); h.tool.inherited(); }
`;
const base = { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': USE };
const RUN = 'src/tool.ts:Tool.run@2';
export const scenarios = {
  // 1 the field's type changes
  fieldTypeChanges: { files: base, steps: [{ 'src/holder.ts': `import { Other } from './tool';\nexport class Holder { tool: Other = new Other(); }\n` }] },
  // 2 the annotation goes
  annotationRemoved: { files: base, steps: [{ 'src/holder.ts': `import { Tool } from './tool';\nexport class Holder { tool = make(); }\ndeclare function make(): Tool;\n` }] },
  // 3 the annotation comes
  annotationAdded: { files: { ...base, 'src/holder.ts': `import { Tool } from './tool';\nexport class Holder { tool = make(); }\ndeclare function make(): Tool;\n` }, steps: [{ 'src/holder.ts': HOLDER }], expect: [RUN] },
  // 4 the type is renamed where it is declared only (holder now names nothing)
  typeRenamedInItsFile: { files: base, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }] },
  // 5 and renamed back in a second run
  typeRenamedAndBack: { files: base, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }], expect: [RUN] },
  // 6 the type moves to another file, the holder follows
  typeMovesFile: { files: base, steps: [{ 'src/tool.ts': `export class Base { inherited(): void {} }\nexport class Other { run(): void {} }\n`, 'src/tool2.ts': `import { Base } from './tool';\nexport class Tool extends Base { run(): void {} }\n`, 'src/holder.ts': HOLDER.replace("'./tool'", "'./tool2'") }] },
  // 7 the type moves, and a barrel the holder imports from is what follows
  typeMovesBehindBarrel: {
    files: { ...base, 'src/barrel.ts': `export { Tool } from './tool';\n`, 'src/holder.ts': HOLDER.replace("'./tool'", "'./barrel'"), 'src/tool2.ts': `export class Tool { run(): void {} inherited(): void {} }\n` },
    steps: [{ 'src/barrel.ts': `export { Tool } from './tool2';\n` }],
  },
  // 8 the extends of the last type changes
  extendsChanges: { files: base, steps: [{ 'src/tool.ts': TOOL.replace('Tool extends Base', 'Tool extends Other') }] },
  // 9 the type's file is added after the holder named it
  typeFileAdded: { files: { 'src/holder.ts': HOLDER, 'src/use.ts': USE }, steps: [{ 'src/tool.ts': TOOL }], expect: [RUN] },
  // 10 the type's file is deleted
  typeFileDeleted: { files: base, steps: [{ 'src/tool.ts': null }] },
  // 11 the holder's file is deleted
  holderFileDeleted: { files: base, steps: [{ 'src/holder.ts': null }] },
  // 12 the holder's file is added
  holderFileAdded: { files: { 'src/tool.ts': TOOL, 'src/use.ts': USE }, steps: [{ 'src/holder.ts': HOLDER }], expect: [RUN] },
  // 13 only a method body in the last type
  bodyOnly: { files: base, steps: [{ 'src/tool.ts': TOOL.replace('run(): void {}', 'run(): void { void 0; }') }], expect: [RUN] },
  // 14 lines move in the last type
  linesMove: { files: base, steps: [{ 'src/tool.ts': '\n\n' + TOOL }] },
  // 15 a nearer parent gains the member
  nearerParentGains: {
    files: { ...base, 'src/holder.ts': `import { Tool } from './tool';\nimport { Mid } from './mid';\nexport class Top { tool: Tool = new Tool(); }\nexport class Holder extends Mid { }\n`, 'src/mid.ts': `import { Top } from './holder';\nexport class Mid extends Top { }\n` },
    steps: [{ 'src/mid.ts': `import { Top } from './holder';\nimport { Other } from './tool';\nexport class Mid extends Top { declare tool: Other; }\n` }],
  },
  // 16 a nearer parent gains the member with no type
  nearerParentGainsUntyped: {
    files: { ...base, 'src/holder.ts': `import { Tool } from './tool';\nimport { Mid } from './mid';\nexport class Top { tool: Tool = new Tool(); }\nexport class Holder extends Mid { }\n`, 'src/mid.ts': `import { Top } from './holder';\nexport class Mid extends Top { }\n` },
    steps: [{ 'src/mid.ts': `import { Top } from './holder';\nexport class Mid extends Top { tool = make(); }\ndeclare function make(): any;\n` }],
  },
  // 17 the parent in the middle gets a file
  middleParentFileAdded: {
    files: { ...base, 'src/holder.ts': `import { Mid } from './mid';\nexport class Holder extends Mid { }\n`, 'src/top.ts': `import { Tool } from './tool';\nexport class Top { tool: Tool = new Tool(); }\n` },
    steps: [{ 'src/mid.ts': `import { Top } from './top';\nexport class Mid extends Top { }\n` }], expect: [RUN],
  },
  // 18 the parent in the middle loses its file
  middleParentFileDeleted: {
    files: { ...base, 'src/holder.ts': `import { Mid } from './mid';\nexport class Holder extends Mid { }\n`, 'src/top.ts': `import { Tool } from './tool';\nexport class Top { tool: Tool = new Tool(); }\n`, 'src/mid.ts': `import { Top } from './top';\nexport class Mid extends Top { }\n` },
    steps: [{ 'src/mid.ts': null }],
  },
  // 19 a barrel between the holder and the type is edited
  barrelBetweenEdited: {
    files: { ...base, 'src/barrel.ts': `export * from './tool';\n`, 'src/holder.ts': HOLDER.replace("'./tool'", "'./barrel'") },
    steps: [{ 'src/barrel.ts': `export { Other as Tool } from './tool';\n` }],
  },
  // 20 a barrel between the caller and the holder is edited
  barrelBeforeHolderEdited: {
    files: { ...base, 'src/barrel.ts': `export * from './holder';\n`, 'src/holder2.ts': `import { Other } from './tool';\nexport class Holder { tool: Other = new Other(); }\n`, 'src/use.ts': USE.replace("'./holder'", "'./barrel'") },
    steps: [{ 'src/barrel.ts': `export * from './holder2';\n` }],
  },
  // 21 a barrel's star target gets a file
  barrelStarTargetAdded: {
    files: { 'src/holder.ts': HOLDER.replace("'./tool'", "'./barrel'"), 'src/use.ts': USE, 'src/barrel.ts': `export * from './tool';\n` },
    steps: [{ 'src/tool.ts': TOOL }], expect: [RUN],
  },
  // 22 two edits in one run: the field's type and the type's parent
  twoEdits: { files: base, steps: [{ 'src/holder.ts': `import { Other } from './tool';\nexport class Holder { tool: Other = new Other(); }\n`, 'src/tool.ts': TOOL.replace('export class Other {', 'export class Other extends Base {').replace('run(): void {} inherited(): void {} }', 'run(): void {} }') }] },
  // 23 the caller is deleted
  callerDeleted: { files: base, steps: [{ 'src/use.ts': null }] },
  // 24 the caller's chain call is removed
  callRemoved: { files: base, steps: [{ 'src/use.ts': `import type { Holder } from './holder';\nexport function use(h: Holder): void { void h; }\n` }] },
  // 25 the caller sorts before everything it reads
  callerSortsFirst: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/a-use.ts': USE }, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }], expect: [RUN] },
  // 26 the caller sorts after everything it reads
  callerSortsLast: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/z-use.ts': USE }, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }], expect: [RUN] },
  // 27 the holder sorts after the caller, the type gets a file
  holderSortsLast: { files: { 'src/z-holder.ts': HOLDER, 'src/a-use.ts': USE.replace("'./holder'", "'./z-holder'") }, steps: [{ 'src/tool.ts': TOOL }], expect: [RUN] },
  // 28 the caller is written in the run that makes the type appear
  callerWrittenWithTypeAdded: { files: { 'src/holder.ts': HOLDER, 'src/use.ts': USE }, steps: [{ 'src/tool.ts': TOOL, 'src/use.ts': USE + '// touched\n' }], expect: [RUN] },
  // 29 the caller is written in the run that renames the type back
  callerWrittenWithTypeBack: { files: { ...base, 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, steps: [{ 'src/tool.ts': TOOL, 'src/use.ts': USE + '// touched\n' }], expect: [RUN] },
  // 30 a three-link chain where the middle type gets a file
  threeLinks: {
    files: { 'src/tool.ts': TOOL, 'src/outer.ts': `import { Holder } from './holder';\nexport class Outer { holder: Holder = new Holder(); }\n`, 'src/use.ts': `import type { Outer } from './outer';\nexport function use(o: Outer): void { o.holder.tool.run(); }\n` },
    steps: [{ 'src/holder.ts': HOLDER }], expect: [RUN],
  },
  // 31 a three-link chain where the middle type's field changes
  threeLinksMiddleChanges: {
    files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/outer.ts': `import { Holder } from './holder';\nexport class Outer { holder: Holder = new Holder(); }\n`, 'src/use.ts': `import type { Outer } from './outer';\nexport function use(o: Outer): void { o.holder.tool.run(); }\n` },
    steps: [{ 'src/holder.ts': `import { Other } from './tool';\nexport class Holder { tool: Other = new Other(); }\n` }],
  },
  // 32 `this.f.m()` with the field inherited, the parent's field changes
  thisInherited: {
    files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': `import { Holder } from './holder';\nexport class Sub extends Holder { go(): void { this.tool.run(); } }\n` },
    steps: [{ 'src/holder.ts': `import { Other } from './tool';\nexport class Holder { tool: Other = new Other(); }\n` }],
  },
  // 33 an interface member, the interface gains a parent that declares it
  interfaceGainsParent: {
    files: { 'src/tool.ts': TOOL, 'src/holder.ts': `export interface Holder { }\n`, 'src/shape.ts': `import type { Tool } from './tool';\nexport interface Shape { tool: Tool }\n`, 'src/use.ts': USE },
    steps: [{ 'src/holder.ts': `import type { Shape } from './shape';\nexport interface Holder extends Shape { }\n` }], expect: [RUN],
  },
  // 34 a static field
  staticField: {
    files: { 'src/tool.ts': TOOL, 'src/holder.ts': `import { Tool } from './tool';\nexport class Holder { static tool: Tool = new Tool(); }\n`, 'src/use.ts': `import { Holder } from './holder';\nexport function use(): void { Holder.tool.run(); }\n` },
    steps: [{ 'src/holder.ts': `import { Tool } from './tool';\nexport class Holder { tool: Tool = new Tool(); }\n` }],
  },
  // 35 the type goes from a class to a function of the same name
  typeBecomesFunction: { files: base, steps: [{ 'src/tool.ts': `export function Tool(): void {}\nexport class Base { inherited(): void {} }\n` }] },
  // 36 a default export is the type
  defaultExport: {
    files: { 'src/tool.ts': `export default class Tool { run(): void {} }\n`, 'src/holder.ts': `import T from './tool';\nexport class Holder { tool: T = new T(); }\n`, 'src/use.ts': `import type { Holder } from './holder';\nexport function use(h: Holder): void { h.tool.run(); }\n` },
    steps: [{ 'src/tool.ts': `export default class Renamed { run(): void {} }\n` }],
  },
  // 37 a file added in front of the one the holder imports (x.ts before x/index.ts)
  shadowingFileAdded: {
    files: { 'src/tool/index.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': USE },
    steps: [{ 'src/tool.ts': `export class Tool { run(): void {} inherited(): void {} }\n` }],
  },
  // 38 the member's owner is an alias of an intersection and a part changes
  aliasOwner: {
    files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/both.ts': `import type { Holder } from './holder';\nexport interface Extra { extra: number }\nexport type Both = Extra & Holder;\n`, 'src/use.ts': `import type { Both } from './both';\nexport function use(h: Both): void { h.tool.run(); }\n` },
    steps: [{ 'src/both.ts': `import type { Tool } from './tool';\nimport type { Holder } from './holder';\nexport interface Extra { extra: number; tool: Tool }\nexport type Both = Extra & Holder;\n` }, { 'src/holder.ts': `import { Other } from './tool';\nexport class Holder { tool: Other = new Other(); }\n` }],
  },
};
