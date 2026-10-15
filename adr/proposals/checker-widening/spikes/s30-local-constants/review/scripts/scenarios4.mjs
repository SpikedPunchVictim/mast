const TOOL = `export class Tool { run(): void {} }\nexport class Other { run(): void {} }\n`;
const types = (o = {}) => `import { Tool, Other } from './tool.js';
export class Holder { ${o.tool ?? 'tool!: Tool;'} ${o.maker ?? 'maker!: Maker;'} ${o.inner ?? 'inner!: Holder;'} ${o.extra ?? ''} }
export class Maker { ${o.make ?? 'make(): Tool { return new Tool(); }'} ${o.later ?? 'later(): Promise<Tool> { return null!; }'} ${o.holder ?? 'holder(): Holder { return new Holder(); }'} static create(): Maker { return new Maker(); } }
export type Keep = Tool | Other;
`;
const USE = `import type { Holder, Maker } from './types.js';
export function aCall(m: Maker): void { const t = m.make(); t.run(); }
export async function anAwait(m: Maker): Promise<void> { const t = await m.later(); t.run(); }
export function aField(h: Holder): void { const t = h.tool; t.run(); }
export function twoSteps(m: Maker): void { const h = m.holder(); const t = h.tool; t.run(); }
export function destructured(h: Holder): void { const { tool } = h; tool.run(); }
export function nested(h: Holder): void { const { inner: { tool: deep } } = h; deep.run(); }
export function fromCall(m: Maker): void { const { tool } = m.holder(); tool.run(); }
export function inParam({ tool, maker }: Holder): void { tool.run(); maker.make(); }
export function nestedParam({ inner: { tool } }: Holder): void { tool.run(); }
export function chainAfter({ maker }: Holder): void { const t = maker.make(); t.run(); }
export class User { constructor(private readonly holder: Holder) {} a(): void { const { holder } = this; holder.tool.run(); } b(): void { const h = this.holder; const { tool } = h; tool.run(); } }
`;
const raw = {
  fieldTypeChanges: { files: {}, steps: [{ T: types({ tool: 'tool!: Other;' }) }, { T: types() }] },
  fieldBecomesUnion: { files: {}, steps: [{ T: types({ tool: 'tool!: Tool | Other;' }) }, { T: types() }] },
  fieldBecomesOptional: { files: {}, steps: [{ T: types({ tool: 'tool?: Tool;' }) }, { T: types({ tool: 'tool: any;' }) }, { T: types() }] },
  fieldRemoved: { files: {}, steps: [{ T: types({ tool: '' }) }, { T: types() }] },
  fieldBecomesMethod: { files: {}, steps: [{ T: types({ tool: 'tool(): Tool { return null!; }' }) }, { T: types({ tool: 'get tool(): Other { return null!; }' }) }, { T: types() }] },
  fieldBecomesStatic: { files: {}, steps: [{ T: types({ tool: 'static tool: Tool;' }) }, { T: types({ tool: 'static tool: Other; tool!: Tool;' }) }, { T: types() }] },
  returnChanges: { files: {}, steps: [{ T: types({ make: 'make(): Other { return null!; }' }) }, { T: types({ make: 'make() { return null!; }' }) }, { T: types() }] },
  promiseToggles: { files: {}, steps: [{ T: types({ later: 'later(): Tool { return null!; }' }) }, { T: types({ make: 'make(): Promise<Tool> { return null!; }' }) }, { T: types() }] },
  holderReturnChanges: { files: {}, steps: [{ T: types({ holder: 'holder(): Maker { return this; }' }) }, { T: types({ holder: 'holder(): Holder | null { return null; }' }) }, { T: types() }] },
  innerChanges: { files: {}, steps: [{ T: types({ inner: 'inner!: Maker;' }) }, { T: types({ inner: '' }) }, { T: types({ inner: 'inner!: Holder;', extra: 'spare!: Other;' }) }, { T: types() }] },
  makerFieldChanges: { files: {}, steps: [{ T: types({ maker: 'maker!: Holder;' }) }, { T: types({ maker: 'maker!: Promise<Maker>;' }) }, { T: types() }] },
  toolRenamed: { files: {}, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }] },
  toolRunMoves: { files: {}, steps: [{ 'src/tool.ts': `export class TB { run(): void {} }\nexport class Tool extends TB { }\nexport class Other { run(): void {} }\n` }, { 'src/tool.ts': `export class Tool { run2(): void {} }\nexport class Other { run(): void {} }\n` }, { 'src/tool.ts': TOOL }] },
  toolFileDeleted: { files: {}, steps: [{ 'src/tool.ts': null }, { 'src/tool.ts': TOOL }] },
  typesFileDeleted: { files: {}, steps: [{ 'src/types.ts': null }, { T: types() }] },
  typesCreatedLate: { files: { T: null }, steps: [{ T: types() }] },
  typesMoved: { files: {}, steps: [{ 'src/types.ts': null, 'src/types/index.ts': types().replace('./tool.js', '../tool.js') }, { 'src/types/index.ts': null, T: types() }] },
  constBecomesLet: { files: {}, steps: [{ USE: USE.replace('const t = m.make(); t.run();', 'let t = m.make(); t.run();') }, { USE }] },
  constSourceChanges: { files: {}, steps: [{ USE: USE.replace('const t = h.tool; t.run(); }\nexport function twoSteps', 'const t = h.maker; t.make(); }\nexport function twoSteps') }, { USE: USE.replace('const { tool } = h; tool.run();', 'const { tool = null! } = h; tool.run();') }, { USE }] },
  constShadowAdded: { files: {}, steps: [{ USE: USE.replace('const t = m.make(); t.run();', 'const t = m.make(); { const m = null as never as { make(): void }; void m; t.run(); }') }, { USE }] },
  paramAnnotationChanges: { files: {}, steps: [{ USE: USE.replace('{ tool, maker }: Holder', '{ tool, maker }: any') }, { USE: USE.replace('{ tool, maker }: Holder', '{ tool, maker }: Holder | Maker') }, { USE }] },
  callerDeletedAndBack: { files: {}, steps: [{ USE: null }, { USE }] },
  subclassAdded: { files: {}, steps: [{ 'src/sub.ts': `import { Holder } from './types.js';\nimport { Other } from './tool.js';\nexport class Sub extends Holder { other!: Other; }\n`, 'src/use2.ts': `import type { Sub } from './sub.js';\nexport function viaSub(s: Sub): void { const { tool, other } = s; tool.run(); other.run(); }\nexport function viaSubParam({ inner: { tool } }: Sub): void { tool.run(); }\n` }, { T: types({ tool: 'tool!: Other;' }) }, { 'src/sub.ts': `import { Other } from './tool.js';\nexport class Sub { other!: Other; }\n` }, { T: types(), 'src/sub.ts': null }] },
  barrel: { files: { 'src/barrel.ts': `export { Holder, Maker } from './types.js';\n`, USE: USE.replace('./types.js', './barrel.js') }, steps: [{ 'src/barrel.ts': `export { Maker as Holder, Maker } from './types.js';\n` }, { 'src/barrel.ts': `export * from './types.js';\n` }, { 'src/barrel.ts': `export { Maker } from './types.js';\n` }, { 'src/barrel.ts': `export { Holder, Maker } from './types.js';\n` }] },
};
export const scenarios = {};
for (const [name, sc] of Object.entries(raw)) {
  for (const caller of ['a-use', 'z-use']) {
    const fix = (files) => Object.fromEntries(Object.entries(files).map(([k, v]) => [k === 'T' ? 'src/types.ts' : k === 'USE' ? `src/${caller}.ts` : k, v]));
    scenarios[`${name}_${caller}`] = { files: fix({ 'src/tool.ts': TOOL, T: types(), USE, ...sc.files }), steps: sc.steps.map(fix) };
  }
}
