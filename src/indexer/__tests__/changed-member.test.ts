import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../graph/db.js';
import { checkAndRefreshIfStale } from '../../mcp/staleness.js';
import { runIndex } from '../index.js';
import { configFor, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// When a member of a class is added, removed or renamed, only the files that
// use that member are linked again (X-23 in
// adr/proposals/lazy-worktree-freshness). Each file here has one call as its
// only tie to the class. While the member is missing the file holds no link, so
// nothing but the rule under test can find it when the member comes back.
// ---------------------------------------------------------------------------

const MODULE = `export class A { run(): void {} }
export class B { run(): void {} }
export class Box { pick(): A { return new A(); } open(): void {} hid(): void {} static of(): void {} }
export class Child extends Box { more(): void {} }
export interface Shape { get(): void }
export interface Wide extends Shape { extra(): void }
export class Gen<X> { val(): void {} }
`;

const FILES: Readonly<Record<string, string>> = {
  'src/barrel.ts': `export * from './m.js';
`,
  'src/quiet.ts': `import {Box} from './m.js';
export class Quiet extends Box {}
`,
  'src/quieter.ts': `import {Quiet} from './quiet.js';
export class Quieter extends Quiet {}
`,
  'src/m0.ts': `import {Box} from './m.js';
export function m0(x: Box): void { x.open(); }
`,
  'src/barrel0.ts': `import {Box} from './barrel.js';
export function barrel0(x: Box): void { x.open(); }
`,
  'src/m1.ts': `import {Box} from './m.js';
export function m1(x: Box): void { x.hid(); }
`,
  'src/barrel1.ts': `import {Box} from './barrel.js';
export function barrel1(x: Box): void { x.hid(); }
`,
  'src/m2.ts': `import {Child} from './m.js';
export function m2(x: Child): void { x.open(); }
`,
  'src/barrel2.ts': `import {Child} from './barrel.js';
export function barrel2(x: Child): void { x.open(); }
`,
  'src/m3.ts': `import {Child} from './m.js';
export function m3(x: Child): void { x.more(); }
`,
  'src/barrel3.ts': `import {Child} from './barrel.js';
export function barrel3(x: Child): void { x.more(); }
`,
  'src/m4.ts': `import {Shape} from './m.js';
export function m4(x: Shape): void { x.get(); }
`,
  'src/barrel4.ts': `import {Shape} from './barrel.js';
export function barrel4(x: Shape): void { x.get(); }
`,
  'src/m5.ts': `import {Wide} from './m.js';
export function m5(x: Wide): void { x.get(); }
`,
  'src/barrel5.ts': `import {Wide} from './barrel.js';
export function barrel5(x: Wide): void { x.get(); }
`,
  'src/m6.ts': `import {Wide} from './m.js';
export function m6(x: Wide): void { x.extra(); }
`,
  'src/barrel6.ts': `import {Wide} from './barrel.js';
export function barrel6(x: Wide): void { x.extra(); }
`,
  'src/m7.ts': `import {Gen} from './m.js';
export function m7(x: Gen<string>): void { x.val(); }
`,
  'src/barrel7.ts': `import {Gen} from './barrel.js';
export function barrel7(x: Gen<string>): void { x.val(); }
`,
  'src/m8.ts': `import {Box} from './m.js';
export function m8(x: Box): void { x.late(); }
`,
  'src/barrel8.ts': `import {Box} from './barrel.js';
export function barrel8(x: Box): void { x.late(); }
`,
  'src/m9.ts': `import {Child} from './m.js';
export function m9(x: Child): void { x.late(); }
`,
  'src/barrel9.ts': `import {Child} from './barrel.js';
export function barrel9(x: Child): void { x.late(); }
`,
  'src/low1.ts': `import {Quiet} from './quiet.js';
export function low1(x: Quiet): void { x.open(); }
`,
  'src/low2.ts': `import {Quieter} from './quieter.js';
export function low2(x: Quieter): void { x.open(); }
`,
  'src/low3.ts': `import {Quieter} from './quieter.js';
export function low3(x: Quieter): void { x.late(); }
`,
  'src/stat1.ts': `import {Box} from './m.js';
export function stat1(x: Box): void { Box.of(); }
`,
  'src/stat2.ts': `import {Child} from './m.js';
export function stat2(x: Child): void { Child.of(); }
`,
  'src/stat3.ts': `import {Quieter} from './quieter.js';
export function stat3(x: Quieter): void { Quieter.of(); }
`,
  'src/own.ts': `import {Quieter} from './quieter.js';
export class Own extends Quieter { go(): void { this.open(); this.late(); } }
`,
  'src/between.ts': `import {Box, Child, Gen} from './m.js';
import {Quieter} from './quieter.js';
const box = new Box(); export const low = new Quieter();
export const bn = box.open.bind(box); export const ref = box.open; export const { open: taken } = box; export const st = Box.of; export const table = { a: box.open, b: () => box.open(), c: box };
export function wrap() { return low.pick(); } export function handed() { return box.pick(); } export const viaArrow = () => box.pick(); export const kept = box.pick(); export const gen = new Gen<Box>();
export class Holder { inner = box.pick(); get it() { return box.pick(); } give() { return low.pick(); } static made = new Child().pick(); }
`,
  'src/via0.ts': `import {bn} from './between.js';
export function via0(): void { bn(); }
`,
  'src/via1.ts': `import {ref} from './between.js';
export function via1(): void { ref(); }
`,
  'src/via2.ts': `import {taken} from './between.js';
export function via2(): void { taken(); }
`,
  'src/via3.ts': `import {st} from './between.js';
export function via3(): void { st(); }
`,
  'src/via4.ts': `import {table} from './between.js';
export function via4(): void { table.a(); }
`,
  'src/via5.ts': `import {table} from './between.js';
export function via5(): void { table.b(); }
`,
  'src/via6.ts': `import {table} from './between.js';
export function via6(): void { table.c.hid(); }
`,
  'src/via7.ts': `import {wrap} from './between.js';
export function via7(): void { wrap().run(); }
`,
  'src/via8.ts': `import {handed} from './between.js';
export function via8(): void { handed().run(); }
`,
  'src/via9.ts': `import {viaArrow} from './between.js';
export function via9(): void { viaArrow().run(); }
`,
  'src/via10.ts': `import {kept} from './between.js';
export function via10(): void { kept.run(); }
`,
  'src/via11.ts': `import {low} from './between.js';
export function via11(): void { low.pick().run(); }
`,
  'src/via12.ts': `import {gen} from './between.js';
export function via12(): void { gen.val(); }
`,
  'src/via13.ts': `import {Holder} from './between.js';
export function via13(): void { new Holder().inner.run(); }
`,
  'src/via14.ts': `import {Holder} from './between.js';
export function via14(): void { new Holder().it.run(); }
`,
  'src/via15.ts': `import {Holder} from './between.js';
export function via15(): void { new Holder().give().run(); }
`,
  'src/via16.ts': `import {Holder} from './between.js';
export function via16(): void { Holder.made.run(); }
`,
  'src/renames.ts': `import {bn} from './between.js';
export { bn as other };
`,
  'src/passes.ts': `export { bn as third } from './between.js';
export * as all from './between.js';
`,
  'src/dflt.ts': `import {Box} from './m.js';
const box = new Box(); const d = box.open.bind(box);
export default d;
`,
  'src/lowbind.ts': `import {Quieter} from './quieter.js';
const q = new Quieter(); export const lb = q.open.bind(q); export const lh = q.hid.bind(q);
`,
  'src/rebind.ts': `import {bn} from './between.js';
export const again = bn; export const again2 = bn.bind(null);
`,
  'src/bound0.ts': `import {other} from './renames.js';
export function bound0(): void { other(); }
`,
  'src/bound1.ts': `import {third} from './passes.js';
export function bound1(): void { third(); }
`,
  'src/bound2.ts': `import {all} from './passes.js';
export function bound2(): void { all.bn(); }
`,
  'src/bound3.ts': `import z from './dflt.js';
export function bound3(): void { z(); }
`,
  'src/bound4.ts': `import * as ns from './between.js';
export function bound4(): void { ns.bn(); }
`,
  'src/bound5.ts': `import {bn as y} from './between.js';
export function bound5(): void { y(); }
`,
  'src/bound6.ts': `import {lb} from './lowbind.js';
export function bound6(): void { lb(); }
`,
  'src/bound7.ts': `import {lh} from './lowbind.js';
export function bound7(): void { lh(); }
`,
  'src/bound8.ts': `import {again} from './rebind.js';
export function bound8(): void { again(); }
`,
  'src/bound9.ts': `import {again2} from './rebind.js';
export function bound9(): void { again2(); }
`,
  'src/waits.ts': `import {Box} from './m.js';
export async function waits(x: Box): Promise<void> { (await x).hid(); }
export async function waits2(): Promise<void> { const y = await new Box(); y.pick().run(); }
`,
  'src/again.ts': `import {wrap, kept} from './between.js';
export const twice = wrap(); export function thrice() { return kept; }
`,
  'src/end.ts': `import {twice, thrice} from './again.js';
export function end1(): void { twice.run(); }
export function end2(): void { thrice().run(); }
`,
};

/** What is replaced in the module, and with what. */
const EDITS: readonly { readonly what: string; readonly from: string; readonly to: string }[] = [
  { what: 'then added', from: 'pick()', to: 'then(): void {} pick()' },
  { what: 'pick', from: 'pick(): A { return new A(); } ', to: '' },
  { what: 'pick retyped', from: 'pick(): A { return new A(); }', to: 'pick(): B { return new B(); }' },
  { what: 'pick renamed', from: 'pick()', to: 'pick2()' },
  { what: 'pick overridden', from: 'more()', to: 'pick(): B { return new B(); } more()' },
  { what: 'pick static', from: 'pick()', to: 'static pick()' },
  { what: 'pick a field', from: 'pick(): A { return new A(); }', to: 'pick = (): A => new A();' },
  { what: 'pick a getter', from: 'pick()', to: 'get pick()' },
  { what: 'A.run', from: 'A { run(): void {} }', to: 'A { }' },
  { what: 'pick overridden below', from: 'export class Gen', to: 'export class Mid extends Box { pick(): B { return new B(); } }\nexport class Gen' },
  { what: 'open', from: 'open(): void {} hid', to: 'hid' },
  { what: 'hid', from: ' hid(): void {}', to: '' },
  { what: 'of', from: ' static of(): void {}', to: '' },
  { what: 'more', from: ' more(): void {}', to: '' },
  { what: 'get', from: ' get(): void ', to: ' ' },
  { what: 'extra', from: ' extra(): void ', to: ' ' },
  { what: 'val', from: ' val(): void {}', to: '' },
  { what: 'late added', from: 'static of', to: 'late(): void {} static of' },
  { what: 'late as a field', from: 'static of', to: 'late = (): void => {}; static of' },
  { what: 'open overridden', from: 'more()', to: 'open(): void {} more()' },
  { what: 'open static', from: 'open()', to: 'static open()' },
  { what: 'of not static', from: 'static of', to: 'of' },
  { what: 'constructor added', from: 'open()', to: 'constructor() {} open()' },
];

describe('files whose only tie to a class is a call of one member', () => {
  let dir: string;

  beforeEach(async () => {
    dir = makeProject('changed-member');
    writeFiles(dir, { ...FILES, 'src/m.ts': MODULE });
    await indexFull(dir);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it.each(EDITS)('have the links of a full index: $what, and back', async ({ from, to }) => {
    expect(MODULE.split(from)).toHaveLength(2);

    editFile(dir, 'src/m.ts', MODULE.replace(from, to));
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);

    editFile(dir, 'src/m.ts', MODULE);
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });
});

describe('the files linked again when a member changes', () => {
  const text = 'export class Two { alpha(): number { return 1; } beta(): number { return 1; } }\n';
  const callsAlpha = `import { Two } from './m.js';\nexport function first(two: Two): void { two.alpha(); }\n`;
  let dir: string;

  beforeEach(async () => {
    dir = makeProject('changed-member-few');
    writeFiles(dir, {
      'src/m.ts': text,
      'src/first.ts': callsAlpha,
      'src/second.ts': `import { Two } from './m.js';\nexport function second(two: Two): void { two.beta(); }\n`,
      'src/neither.ts': `import { Two } from './m.js';\nexport function make(): Two { return new Two(); }\n`,
    });
    await indexFull(dir);
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it.each([
    { what: 'one renamed', from: 'alpha()', to: 'renamed()', linkedAgain: 1 },
    { what: 'one removed', from: 'alpha(): number { return 1; } ', to: '', linkedAgain: 1 },
    { what: 'one added that nobody calls', from: 'alpha()', to: 'unused(): void {} alpha()', linkedAgain: 0 },
    // Reached by code that does not write the name.
    { what: 'a constructor added', from: 'alpha()', to: 'constructor() {} alpha()', linkedAgain: 3 },
    { what: 'a then added', from: 'alpha()', to: 'then(): void {} alpha()', linkedAgain: 3 },
  ])('are those that name it: $what', async ({ from, to, linkedAgain }) => {
    editFile(dir, 'src/m.ts', text.replace(from, to));

    const result = await runIndex(configFor(dir), { incremental: true });

    expect(result.filesReResolved).toBe(linkedAgain);
    await expectGraphEqualsFullIndex(dir);
  });

  it('include one that names it in the index and not on disk', async () => {
    // The call has no link while the member is missing. The member comes back
    // while the calling file is empty on disk, and the file is then put back as
    // it was indexed, so no run reads it as changed.
    editFile(dir, 'src/m.ts', text.replace('alpha()', 'gone()'));
    await indexIncremental(dir);
    editFile(dir, 'src/first.ts', '');
    editFile(dir, 'src/m.ts', text);
    const config = configFor(dir);
    const db = openDatabase(config.resolved_state_dir);
    try {
      // No time to link: the file is only recorded as waiting.
      await checkAndRefreshIfStale(db, config, 'src/m.ts', 0, undefined, { edgeRepairBudgetMs: 0 });
    } finally {
      await db.destroy();
    }
    editFile(dir, 'src/first.ts', callsAlpha);

    await indexIncremental(dir);

    await expectGraphEqualsFullIndex(dir);
  });
});
