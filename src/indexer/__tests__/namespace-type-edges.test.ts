import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A type written through a namespace import: `ns.T` where the file has
// `import * as ns from './x'` (L2 / G09 of the 0.5.0 tracker; 808 vscode
// compiler call pairs lacked an edge because a walk went through `extends
// ns.X` or an annotation `ns.T`). The name is placed by the module the
// namespace import names, as a call `ns.f()` is (D167). Where `ns.T` cannot be
// pinned to one declaration there is no edge.
// ---------------------------------------------------------------------------

const EDITOR = `export interface IEditor { focus(): void; getPosition(): number }
export class Base { shared(): void {} }
export type Alias = Other;
export interface Other { focus(): void }
`;

describe('a type written `ns.T`', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('namespace-type-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is the declaration it names for a parameter and a field annotation', async () => {
    writeFiles(dir, {
      'src/editor.ts': EDITOR,
      'src/use.ts': `import * as ns from './editor.js';
export function param(e: ns.IEditor): void { e.focus(); }
declare function make(): ns.IEditor;
export class Holder {
  private readonly _e: ns.IEditor = make();
  run(): void { this._e.focus(); }
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/use.ts:Holder -> src/use.ts:make',
      'POTENTIAL_CALL src/use.ts:Holder.run -> src/editor.ts:IEditor.focus',
      'POTENTIAL_CALL src/use.ts:param -> src/editor.ts:IEditor.focus',
    ], ['POTENTIAL_CALL']);
  });

  it('is the parent of a class and an interface that extend or implement it, so a walk goes through it', async () => {
    writeFiles(dir, {
      'src/editor.ts': EDITOR,
      'src/use.ts': `import * as ns from './editor.js';
export interface IMore extends ns.IEditor { more(): void }
export class Sub extends ns.Base implements ns.IEditor {
  focus(): void {}
  getPosition(): number { return 0; }
}
export function viaInterface(e: IMore): void { e.focus(); }
export function viaClass(s: Sub): void { s.shared(); }
`,
    });

    await expectEdges(dir, [
      'EXTENDS src/use.ts:IMore -> src/editor.ts:IEditor',
      'EXTENDS src/use.ts:Sub -> src/editor.ts:Base',
      'IMPLEMENTS src/use.ts:Sub -> src/editor.ts:IEditor',
      'POTENTIAL_CALL src/use.ts:viaClass -> src/editor.ts:Base.shared',
      'POTENTIAL_CALL src/use.ts:viaInterface -> src/editor.ts:IEditor.focus',
    ], ['POTENTIAL_CALL', 'EXTENDS', 'IMPLEMENTS']);
  });

  it('is the declaration behind a named re-export and behind an `export *` of the module', async () => {
    writeFiles(dir, {
      'src/editor.ts': EDITOR,
      'src/named.ts': `export { IEditor } from './editor.js';\n`,
      'src/star.ts': `export * from './editor.js';\n`,
      'src/use.ts': `import * as viaNamed from './named.js';
import * as viaStar from './star.js';
export function named(e: viaNamed.IEditor): void { e.focus(); }
export function star(e: viaStar.IEditor): void { e.getPosition(); }
export interface P extends viaStar.IEditor {}
export function inherited(p: P): void { p.focus(); }
`,
    });

    await expectEdges(dir, [
      'EXTENDS src/use.ts:P -> src/editor.ts:IEditor',
      'POTENTIAL_CALL src/use.ts:inherited -> src/editor.ts:IEditor.focus',
      'POTENTIAL_CALL src/use.ts:named -> src/editor.ts:IEditor.focus',
      'POTENTIAL_CALL src/use.ts:star -> src/editor.ts:IEditor.getPosition',
    ], ['POTENTIAL_CALL', 'EXTENDS']);
  });

  it('stores no edge for a namespace the module exports whole, a name a namespace import does not bind, or a module that is no indexed file', async () => {
    writeFiles(dir, {
      'src/editor.ts': EDITOR,
      'src/inner.ts': `export * as inner from './editor.js';\n`,
      'src/use.ts': `import * as ns from 'external-package';
import * as outer from './inner.js';
import { inner } from './inner.js';
export function external(e: ns.IEditor): void { e.focus(); }
export function deeper(e: outer.inner.IEditor): void { e.focus(); }
export function named(e: inner.IEditor): void { e.focus(); }
export interface A extends outer.inner.IEditor {}
export interface B extends inner.IEditor {}
export function viaA(a: A): void { a.focus(); }
export function viaB(b: B): void { b.focus(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL', 'EXTENDS']);
  });

  it('goes through a type alias as the same name imported by name does, to what the alias is of', async () => {
    writeFiles(dir, {
      'src/editor.ts': EDITOR,
      'src/use.ts': `import * as ns from './editor.js';
import { Alias } from './editor.js';
export function viaNamespace(a: ns.Alias): void { a.focus(); }
export function viaName(a: Alias): void { a.focus(); }
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/use.ts:viaName -> src/editor.ts:Other.focus',
      'POTENTIAL_CALL src/use.ts:viaNamespace -> src/editor.ts:Other.focus',
    ], ['POTENTIAL_CALL']);
  });

  it('marks the edges of an alias of a union as one of the members, as for a name imported by name', async () => {
    writeFiles(dir, {
      'src/editor.ts': `export interface A { m(): void }\nexport interface B { m(): void; n(): void }\nexport type AorB = A | B;\n`,
      'src/use.ts': `import * as ns from './editor.js';
import { AorB } from './editor.js';
export function viaNamespace(a: ns.AorB): void { a.m(); }
export function viaName(a: AorB): void { a.m(); }
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL (one of 2) src/use.ts:viaName -> src/editor.ts:A.m',
      'POTENTIAL_CALL (one of 2) src/use.ts:viaName -> src/editor.ts:B.m',
      'POTENTIAL_CALL (one of 2) src/use.ts:viaNamespace -> src/editor.ts:A.m',
      'POTENTIAL_CALL (one of 2) src/use.ts:viaNamespace -> src/editor.ts:B.m',
    ], ['POTENTIAL_CALL']);
  });

  it('leaves a walk where it leaves one through a name imported by name, when the parent is in a module that is no indexed file', async () => {
    writeFiles(dir, {
      'src/local.ts': `export interface Local { m(): void }\n`,
      'src/use.ts': `import * as ext from 'external-package';
import { External } from 'external-package';
import { Local } from './local.js';
export interface ViaNamespace extends ext.External, Local {}
export interface ViaName extends External, Local {}
export function a(v: ViaNamespace): void { v.m(); }
export function b(v: ViaName): void { v.m(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  // The compiler narrows a receiver the file tests (`e.hasModel()` is `this is
  // IActive`) to a type that may redeclare the method, so a method found above or
  // through a namespace-qualified type is not that call's. vscode's 117 new wrong
  // pairs of the first build of this rule were all of this shape (s59).
  it('stores no edge for a tested receiver whose method is reached through a namespace-qualified parent or type', async () => {
    writeFiles(dir, {
      'src/editor.ts': `export interface IEditor { focus(): void; getPosition(): number | null }\n`,
      'src/browser.ts': `import * as common from './editor.js';
export interface ICodeEditor extends common.IEditor { hasModel(): this is IActive; own(): void }
export interface IActive extends ICodeEditor { getPosition(): number }
`,
      'src/use.ts': `import * as browser from './browser.js';
import { ICodeEditor } from './browser.js';
export function narrowed(e: ICodeEditor): void { if (e.hasModel()) { e.getPosition(); } }
export function untested(e: ICodeEditor): void { e.focus(); }
declare function focused(): ICodeEditor | undefined;
export function fromACall(): void { const e = focused(); if (e && e.hasModel()) { e.getPosition(); } }
export class Svc { focused(): ICodeEditor | undefined { return undefined; } }
export class Base { ping(): void {} }
export interface Plain extends Base { more(): void }
export class PlainSvc { current(): Plain | undefined { return undefined; } }
export function fromAChain(s: Svc): void { const e = s.focused(); if (e && e.hasModel()) { e.getPosition(); } }
// A parent written by name is read as it was, tested receiver or not.
export function namedParent(s: PlainSvc): void { const p = s.current(); if (p && p.more) { p.ping(); } }
declare function assertType(condition: unknown): asserts condition;
export function asserted(e: ICodeEditor): void { assertType(e.hasModel()); e.getPosition(); }
export function inACondition(e: ICodeEditor, n: number): number { return e.hasModel() && n > 0 ? 1 : e.getPosition() ?? 0; }
export function ownMember(e: ICodeEditor): void { if (e.hasModel()) { e.own(); } }
export class Holder {
  private readonly _e!: browser.ICodeEditor;
  testedField(): void { if (this._e.hasModel()) { this._e.own(); } }
  untestedField(): void { this._e.own(); }
  private readonly _n!: ICodeEditor;
  assertedField(): void { assertType(this._n.hasModel()); this._n.getPosition(); }
}
`,
    });

    await expectEdges(dir, [
      'POTENTIAL_CALL src/use.ts:Holder.untestedField -> src/browser.ts:ICodeEditor.own',
      'POTENTIAL_CALL src/use.ts:narrowed -> src/browser.ts:ICodeEditor.hasModel',
      'POTENTIAL_CALL src/use.ts:asserted -> src/browser.ts:ICodeEditor.hasModel',
      'POTENTIAL_CALL src/use.ts:fromACall -> src/browser.ts:ICodeEditor.hasModel',
      'POTENTIAL_CALL src/use.ts:fromACall -> src/use.ts:focused',
      'POTENTIAL_CALL src/use.ts:fromAChain -> src/browser.ts:ICodeEditor.hasModel',
      'POTENTIAL_CALL src/use.ts:namedParent -> src/use.ts:PlainSvc.current',
      'POTENTIAL_CALL src/use.ts:namedParent -> src/use.ts:Base.ping',
      'POTENTIAL_CALL src/use.ts:fromAChain -> src/use.ts:Svc.focused',
      'POTENTIAL_CALL src/use.ts:asserted -> src/use.ts:assertType',
      'POTENTIAL_CALL src/use.ts:Holder.assertedField -> src/browser.ts:ICodeEditor.hasModel',
      'POTENTIAL_CALL src/use.ts:Holder.assertedField -> src/use.ts:assertType',
      'POTENTIAL_CALL src/use.ts:inACondition -> src/browser.ts:ICodeEditor.hasModel',
      'POTENTIAL_CALL src/use.ts:ownMember -> src/browser.ts:ICodeEditor.hasModel',
      'POTENTIAL_CALL src/use.ts:ownMember -> src/browser.ts:ICodeEditor.own',
      'POTENTIAL_CALL src/use.ts:untested -> src/editor.ts:IEditor.focus',
    ], ['POTENTIAL_CALL']);
  });

  it('is not the namespace when a block around the type declares a namespace of that name', async () => {
    writeFiles(dir, {
      'src/editor.ts': EDITOR,
      'src/use.ts': `import * as ns from './editor.js';
export function shadowed(): void {
  namespace ns { export interface IEditor { focus(): void } }
  const e: ns.IEditor = make();
  e.focus();
}
declare function make(): { focus(): void };
`,
    });

    // The call of `make` is the only edge: `e.focus()` is of the local namespace's type.
    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:shadowed -> src/use.ts:make'], ['POTENTIAL_CALL']);
  });

  it('stores no edge for a type the module does not export', async () => {
    writeFiles(dir, {
      'src/editor.ts': `interface Hidden { focus(): void }\nexport const x = 1;\n`,
      'src/use.ts': `import * as ns from './editor.js';
export function hidden(h: ns.Hidden): void { h.focus(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });
});
