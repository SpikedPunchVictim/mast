const TOOL = `export class Base { inherited(): void {} }
export class Tool extends Base { run(): void {} }
export class Other { run(): void {} inherited(): void {} }
`;
const HOLDER = `import { Tool } from './tool';
export class Holder { tool: Tool = new Tool(); }
`;
const useOf = (holder) => `import type { Holder } from './${holder}';
export function use(h: Holder): void { h.tool.run(); h.tool.inherited(); }
`;
const fillers = (n, body = (i) => `import { Tool } from './tool';\nexport function f${i}(t: Tool): void { t.run(); }\n`) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`src/m${String(i).padStart(2, '0')}.ts`, body(i)]));
const RUN = 'src/tool.ts:Tool.run@2';
export const scenarios = {
  // the reader in an earlier batch of 16 than the holder whose type row was removed by the write
  readerBatchBeforeHolder: { files: { 'src/tool.ts': TOOL, 'src/z-holder.ts': HOLDER, 'src/a-use.ts': useOf('z-holder'), ...fillers(20) }, steps: [{ 'src/tool.ts': TOOL.replace('run(): void {}', 'run(): void { void 0; }') }], expect: ['src/a-use.ts:2\t' + RUN] },
  readerBatchAfterHolder: { files: { 'src/tool.ts': TOOL, 'src/a-holder.ts': HOLDER, 'src/z-use.ts': useOf('a-holder'), ...fillers(20) }, steps: [{ 'src/tool.ts': TOOL.replace('run(): void {}', 'run(): void { void 0; }') }], expect: ['src/z-use.ts:2\t' + RUN] },
  // the same, and the type appears only in this run
  readerBatchBeforeHolderTypeAdded: { files: { 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 '), 'src/z-holder.ts': HOLDER, 'src/a-use.ts': useOf('z-holder'), ...fillers(20) }, steps: [{ 'src/tool.ts': TOOL }], expect: ['src/a-use.ts:2\t' + RUN] },
  // 20 readers, one holder in the middle
  manyReaders: { files: { 'src/tool.ts': TOOL, 'src/m10-holder.ts': HOLDER, ...fillers(24, (i) => useOf('m10-holder').replace('use(', `use${i}(`)) }, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }], expect: [RUN] },
  // a chain of 20 holders each in its own file, the last type rewritten
  longChain: {
    files: { 'src/tool.ts': TOOL, ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`src/h${String(i).padStart(2, '0')}.ts`, i === 19 ? `import { Tool } from './tool';\nexport class H19 { next: Tool = new Tool(); }\n` : `import { H${String(i + 1).padStart(2, '0')} } from './h${String(i + 1).padStart(2, '0')}';\nexport class H${String(i).padStart(2, '0')} { next!: H${String(i + 1).padStart(2, '0')}; }\n`])), 'src/a-use.ts': `import type { H00 } from './h00';\nexport function use(h: H00): void { h${'.next'.repeat(20)}.run(); }\n` },
    steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }, { 'src/h10.ts': `export class H10 { next: unknown; }\n` }, { 'src/h10.ts': `import { H11 } from './h11';\nexport class H10 { next!: H11; }\n` }], expect: [RUN],
  },
  // the middle of a long chain gets its file, the reader sorts first and the batches split
  longChainMiddleAdded: {
    files: { 'src/tool.ts': TOOL, ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`src/h${String(i).padStart(2, '0')}.ts`, i === 19 ? `import { Tool } from './tool';\nexport class H19 { next: Tool = new Tool(); }\n` : `import { H${String(i + 1).padStart(2, '0')} } from './h${String(i + 1).padStart(2, '0')}';\nexport class H${String(i).padStart(2, '0')} { next!: H${String(i + 1).padStart(2, '0')}; }\n`])), 'src/h10.ts': null, 'src/a-use.ts': `import type { H00 } from './h00';\nexport function use(h: H00): void { h${'.next'.repeat(20)}.run(); }\n`, ...fillers(20) },
    steps: [{ 'src/h10.ts': `import { H11 } from './h11';\nexport class H10 { next!: H11; }\n` }], expect: [RUN],
  },
  // every holder's type is in one file that is rewritten: all 20 lose and regain their rows in different batches
  longChainAllInOneTypeFile: {
    files: { 'src/types.ts': Array.from({ length: 21 }, (_, i) => `export class T${i} { run(): void {} }`).join('\n') + '\n',
      ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`src/z${String(19 - i).padStart(2, '0')}.ts`, `import { T${i} } from './types';\n${i < 19 ? `import { W${i + 1} } from './z${String(19 - i - 1).padStart(2, '0')}';\n` : ''}export class W${i} { t: T${i} = new T${i}(); ${i < 19 ? `next!: W${i + 1};` : ''} }\n`])),
      'src/a-use.ts': `import type { W0 } from './z19';\nexport function use(w: W0): void { w${'.next'.repeat(19)}.t.run(); w.next.next.t.run(); w.t.run(); }\n` },
    steps: [{ 'src/types.ts': '// moved\n' + Array.from({ length: 21 }, (_, i) => `export class T${i} { run(): void {} }`).join('\n') + '\n' }], expect: ['src/types.ts:T19.run'],
  },
  // a holder that is a barrel too
  holderIsBarrel: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': `export * from './tool';\n` + HOLDER, 'src/use.ts': `import type { Holder, Tool } from './holder';\nexport function use(h: Holder, t: Tool): void { h.tool.run(); t.inherited(); }\n` }, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }], expect: [RUN] },
  // the reader is a barrel too
  readerIsBarrel: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': `export * from './tool';\n` + useOf('holder'), ...fillers(18) }, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }], expect: [RUN] },
  // reader and holder are one file
  readerIsHolder: { files: { 'src/tool.ts': TOOL, 'src/use.ts': HOLDER + `export function use(h: Holder): void { h.tool.run(); h.tool.inherited(); }\n` }, steps: [{ 'src/tool.ts': TOOL.replace('class Tool ', 'class Tool2 ') }, { 'src/tool.ts': TOOL }], expect: [RUN] },
  // the reader's own class extends a class whose parent gets a file
  ownClassAboveGetsFile: {
    files: { 'src/tool.ts': TOOL, 'src/mid.ts': `import { Top } from './top';\nexport class Mid extends Top { }\n`, 'src/use.ts': `import { Mid } from './mid';\nclass Local extends Mid { go(): void { this.tool.run(); } }\nexport function use(l: Local): void { l.tool.inherited(); }\n` },
    steps: [{ 'src/top.ts': HOLDER.replace('Holder', 'Top') }], expect: [RUN],
  },
  // the caller is the only file written, and what it reads is untouched
  onlyCallerWritten: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': useOf('holder') }, steps: [{ 'src/use.ts': useOf('holder') + `export function more(h: Holder): void { h.tool.inherited(); }\n` }], expect: [RUN] },
  // nothing changed
  nothingChanged: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': useOf('holder') }, steps: [{}], expect: [RUN] },
  // a union alias the member is declared with gains and loses a member
  unionAliasChanges: {
    files: { 'src/tool.ts': TOOL + `export class SubA extends Tool { }\nexport class SubB extends Tool { }\nexport type Subs = SubA | SubB;\n`, 'src/holder.ts': `import type { Subs } from './tool';\nexport class Holder { tool!: Subs; }\n`, 'src/use.ts': useOf('holder') },
    steps: [{ 'src/tool.ts': TOOL + `export class SubA extends Tool { }\nexport class SubB extends Tool { run(): void {} }\nexport type Subs = SubA | SubB;\n` }, { 'src/tool.ts': TOOL + `export class SubA extends Tool { }\nexport class SubB extends Tool { }\nexport type Subs = SubA | SubB;\n` }], expect: [RUN],
  },
  // the union alias lives in a third file and its member's parent changes in a fourth
  unionAliasParentElsewhere: {
    files: { 'src/tool.ts': TOOL, 'src/subs.ts': `import { Tool } from './tool';\nimport { SubB } from './subb';\nexport class SubA extends Tool { }\nexport type Subs = SubA | SubB;\n`, 'src/subb.ts': `import { Tool } from './tool';\nexport class SubB extends Tool { }\n`, 'src/holder.ts': `import type { Subs } from './subs';\nexport class Holder { tool!: Subs; }\n`, 'src/use.ts': useOf('holder') },
    steps: [{ 'src/subb.ts': `import { Other } from './tool';\nexport class SubB extends Other { }\n` }, { 'src/subb.ts': `import { Tool } from './tool';\nexport class SubB extends Tool { }\n` }], expect: [RUN],
  },
  // a member's type is re-pointed by a file re-resolved, not written: the barrel's star target gains the name in front
  starGainsName: {
    files: { 'src/tool.ts': TOOL, 'src/first.ts': `export class Nothing { }\n`, 'src/barrel.ts': `export * from './first';\nexport * from './tool';\n`, 'src/holder.ts': HOLDER.replace("'./tool'", "'./barrel'"), 'src/use.ts': useOf('holder') },
    steps: [{ 'src/first.ts': `export class Tool { run(): void {} inherited(): void {} }\n` }, { 'src/first.ts': `export class Nothing { }\n` }], expect: [RUN],
  },
  // delete and re-add the holder in two runs
  holderDeletedAndBack: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': useOf('holder') }, steps: [{ 'src/holder.ts': null }, { 'src/holder.ts': HOLDER }], expect: [RUN] },
  // the holder is renamed (file), the caller follows in the same run
  holderFileRenamed: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': useOf('holder') }, steps: [{ 'src/holder.ts': null, 'src/holder2.ts': HOLDER, 'src/use.ts': useOf('holder2') }], expect: [RUN] },
  // the holder is renamed (file), the caller is not edited and its import resolves to nothing, then follows
  holderFileRenamedLate: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': useOf('holder') }, steps: [{ 'src/holder.ts': null, 'src/holder2.ts': HOLDER }, { 'src/use.ts': useOf('holder2') }], expect: [RUN] },
  // the field goes static and back
  staticAndBack: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': HOLDER, 'src/use.ts': useOf('holder') }, steps: [{ 'src/holder.ts': HOLDER.replace('tool:', 'static tool:') }, { 'src/holder.ts': HOLDER }], expect: [RUN] },
  // a merged interface in the holder's file gains the member
  mergedInterfaceGains: { files: { 'src/tool.ts': TOOL, 'src/holder.ts': `export class Holder { }\n`, 'src/use.ts': useOf('holder') }, steps: [{ 'src/holder.ts': `import type { Tool } from './tool';\nexport class Holder { }\nexport interface Holder { tool: Tool }\n` }], expect: [RUN] },
  // a .js caller, and a .tsx holder
  otherExtensions: { files: { 'src/tool.ts': TOOL, 'src/holder.tsx': HOLDER, 'src/use.js': `import { Holder } from './holder';\nexport function use() { const h = new Holder(); h.tool.run(); }\n` }, steps: [{ 'src/holder.tsx': HOLDER.replace(/Tool/g, 'Other') }], expect: ['src/tool.ts:Other.run@3'] },
};
