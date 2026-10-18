import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A method called on a local constant (`const q = repo.find(); q.run()`): the
// constant is what it was set from, so the call is read as one on that
// expression, by the chain rules (checker-widening, stage 3 of the member
// types). A name destructured from a constant or a parameter is the member
// of that name.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other { run(): void {} }
export class Holder { tool!: Tool; maker!: Maker; }
export class Maker {
  make(): Tool { return new Tool(); }
  later(): Promise<Tool> { return Promise.resolve(new Tool()); }
  holder(): Holder { return new Holder(); }
}
`;
const TYPES_CALLS = [
  'POTENTIAL_CALL src/types.ts:Maker.holder -> src/types.ts:Holder',
  'POTENTIAL_CALL src/types.ts:Maker.later -> src/types.ts:Tool',
  'POTENTIAL_CALL src/types.ts:Maker.make -> src/types.ts:Tool',
];
const RUN = 'src/types.ts:Tool.run';

describe('a call on a local constant', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('local-binding-chain-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the constant as the expression it was set from', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Holder, Maker } from './types.js';
export function fromACall(m: Maker): void { const t = m.make(); t.run(); }
export async function fromAnAwait(m: Maker): Promise<void> { const t = await m.later(); t.run(); }
export function fromAField(h: Holder): void { const t = h.tool; t.run(); }
export function fromAName(m: Maker): void { const same = m; same.make(); }
export function twoSteps(m: Maker): void { const h = m.holder(); const t = h.tool; t.run(); }
export function aChainAfter(m: Maker): void { const h = m.holder(); h.maker.make().run(); }
export function inAClosure(m: Maker): () => void { const t = m.make(); return () => t.run(); }
export class User {
  constructor(private readonly holder: Holder) {}
  fromThis(): void { const h = this.holder; h.tool.run(); }
  fromThisItself(): void { const self = this; self.fromThis(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        ...TYPES_CALLS,
        'POTENTIAL_CALL src/use.ts:User.fromThis -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:User.fromThisItself -> src/use.ts:User.fromThis',
        'POTENTIAL_CALL src/use.ts:aChainAfter -> src/types.ts:Maker.holder',
        'POTENTIAL_CALL src/use.ts:aChainAfter -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:aChainAfter -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:fromACall -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:fromACall -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:fromAField -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:fromAName -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:fromAnAwait -> src/types.ts:Maker.later',
        'POTENTIAL_CALL src/use.ts:fromAnAwait -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:inAClosure -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:inAClosure -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:twoSteps -> src/types.ts:Maker.holder',
        'POTENTIAL_CALL src/use.ts:twoSteps -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads a destructured name as the member of that name', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Holder, Maker } from './types.js';
export function fromAParameter(h: Holder): void { const { tool } = h; tool.run(); }
export function renamed(h: Holder): void { const { tool: mine } = h; mine.run(); }
export function nested(m: { holder: Holder }, h: Holder): void { const { maker: { make } , maker } = h; void make; maker.make(); }
export function fromACall(m: Maker): void { const { tool } = m.holder(); tool.run(); }
export function inTheParameter({ tool, maker: made }: Holder): void { tool.run(); made.make(); }
export class User {
  holder!: Holder;
  fromThis(): void { const { holder } = this; holder.tool.run(); }
  inAMethodParameter({ tool }: Holder): void { tool.run(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        ...TYPES_CALLS,
        'POTENTIAL_CALL src/use.ts:User.fromThis -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:User.inAMethodParameter -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:fromACall -> src/types.ts:Maker.holder',
        'POTENTIAL_CALL src/use.ts:fromACall -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:fromAParameter -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:inTheParameter -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:inTheParameter -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:nested -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:renamed -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the name may be something else at the call', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Holder, Maker, Other, Tool } from './types.js';
interface Fake { make(): Other }
export function reassignable(m: Maker): void { let t = m.make(); t.run(); }
export function aVar(m: Maker): void { var t = m.make(); t.run(); }
export function defaulted(h: Holder, o: Tool): void { const { tool = o } = h; tool.run(); }
export function fromAnArray(m: Maker): void { const [t] = [m.make()]; t.run(); }
export function theRest(h: Holder): void { const { ...rest } = h; rest.tool.run(); }
export function computedKey(h: Holder): void { const { ['tool']: t } = h; t.run(); }
export function hiddenInABlock(m: Maker, o: unknown): void { const t = m.make(); { const t = o as { run(): void }; t.run(); } }
export function rootIsABlockConstantAtTheCall(m: Maker, fake: Fake): void { const t = m.make(); { const m = fake; void m; t.run(); } }
export function rootIsAParameterAtTheCall(m: Maker, list: Fake[]): void { const t = m.make(); list.forEach((m: Fake) => { void m; t.run(); }); }
export function defaultedParameter({ tool = undefined as never }: Holder): void { tool.run(); }
export function annotated(m: Maker): void { const t: { run(): void } = m.make(); t.run(); }
export function conditional(m: Maker, a: boolean): void { const t = a ? m.make() : m.make(); t.run(); }
`,
    });

    await expectEdges(
      dir,
      [
        ...TYPES_CALLS,
        'POTENTIAL_CALL src/use.ts:aVar -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:annotated -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:conditional -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:fromAnArray -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:hiddenInABlock -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:reassignable -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:rootIsABlockConstantAtTheCall -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:rootIsAParameterAtTheCall -> src/types.ts:Maker.make',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // The review's wrong edges (spikes/s30-local-constants/review/findings.txt).
  it('stores no edge where a comment, an await or an intersection says the type is another', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Tool { run(): void {} }
export class Other { run(): void {} }
export class SubTool extends Tool { override run(): void {} }
export class Res { run(): void {} then(cb: (t: Tool) => void): void { cb(new Tool()); } }
export class Holder { tool!: Tool; res!: Res; }
export class SubHolder { tool!: SubTool; }
`,
      'src/a.js': `export function jsAnnotated(/** @type {import('./types.js').SubHolder} */ s) {
  /** @type {import('./types.js').Tool} */
  const t = s.tool;
  t.run();
}
export function jsCast(/** @type {import('./types.js').Holder} */ h) {
  const t = /** @type {import('./types.js').Other} */ (h.tool);
  t.run();
}
export function jsCastOfAMember(/** @type {import('./types.js').Holder} */ h) {
  const t = /** @type {{ tool: import('./types.js').Other }} */ (h).tool;
  t.run();
}
`,
      'src/b.js': `import { Holder, SubHolder } from './types.js';
export function jsAnnotated() {
  const s = new SubHolder();
  /** @type {import('./types.js').Tool} */
  const t = s.tool;
  t.run();
}
export function jsCast() {
  const h = new Holder();
  const t = /** @type {import('./types.js').Other} */ (h.tool);
  t.run();
}
export function jsCastOfAMember() {
  const h = new Holder();
  const t = /** @type {{ tool: import('./types.js').Other }} */ (h).tool;
  t.run();
}
export function jsCastDestructured() {
  const h = new Holder();
  /** @type {{ tool: import('./types.js').Other }} */
  const { tool } = /** @type {any} */ (h);
  tool.run();
}
`,
      'src/use.ts': `import type { Holder, Other } from './types.js';
export async function thenableConstant(h: Holder): Promise<void> { const r = h.res; (await r).run(); }
export async function thenableParameter({ res }: Holder): Promise<void> { (await res).run(); }
export function omitted({ tool }: Omit<Holder, 'tool'> & { tool: Other }): void { tool.run(); }
export function anyMember({ tool }: Holder & { tool: any }): void { tool.run(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/b.js:jsAnnotated -> src/types.ts:SubHolder',
        'POTENTIAL_CALL src/b.js:jsCast -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:jsCastDestructured -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:jsCastOfAMember -> src/types.ts:Holder',
        'POTENTIAL_CALL src/types.ts:Res.then -> src/types.ts:Tool',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // D188: a JSDoc cast in a JavaScript file is the type its comment says, not
  // the type of the expression in the brackets. Better no edge than a wrong one.
  it('stores no edge through brackets that a JSDoc @type or @satisfies comment precedes', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/b.js': `import { Holder, Tool } from './types.js';
export function castInPlace() {
  const h = new Holder();
  /** @type {import('./types.js').Other} */ (h.tool).run();
}
export function castSatisfies() {
  const h = new Holder();
  /** @satisfies {import('./types.js').Other} */ (h.tool).run();
}
export function castBase() {
  const h = new Holder();
  /** @type {{ tool: import('./types.js').Other }} */ (h).tool.run();
}
export function castOfCall() {
  const h = new Holder();
  /** @type {import('./types.js').Other} */ (h.maker.make()).run();
}
export function castInTheMiddle() {
  const h = new Holder();
  (/** @type {import('./types.js').Other} */ (h.maker.make())).run();
}
export function castOfNew() {
  new Holder();
  /** @type {import('./types.js').Other} */ (new Tool()).run();
}
export function castInAnExpression() {
  const h = new Holder();
  const x = 1 + /** @type {import('./types.js').Other} */ (h.tool).run();
  return x;
}
export function castBehindAConstant() {
  const h = new Holder();
  const t = /** @type {import('./types.js').Other} */ (h.maker.make()).self;
  t.run();
}
export function uncast() {
  const h = new Holder();
  (h.tool).run();
}
export function plainComment() {
  const h = new Holder();
  /** The tool. */ (h.tool).run();
}
export function typedefComment() {
  const h = new Holder();
  /** @typedef {number} N */ (h.tool).run();
}
`,
    });

    await expectEdges(
      dir,
      [
        ...TYPES_CALLS,
        'POTENTIAL_CALL src/b.js:castBehindAConstant -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:castBehindAConstant -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/b.js:castBase -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:castInAnExpression -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:castInPlace -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:castInTheMiddle -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:castInTheMiddle -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/b.js:castOfCall -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:castOfCall -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/b.js:castOfNew -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:castOfNew -> src/types.ts:Tool',
        'POTENTIAL_CALL src/b.js:castSatisfies -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:plainComment -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:plainComment -> ' + RUN,
        'POTENTIAL_CALL src/b.js:typedefComment -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:typedefComment -> ' + RUN,
        'POTENTIAL_CALL src/b.js:uncast -> src/types.ts:Holder',
        'POTENTIAL_CALL src/b.js:uncast -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
  });

  // The compiler ignores a JSDoc @type in a TypeScript file, so the call is on Tool.
  it('keeps the edge through brackets that a JSDoc @type precedes in a TypeScript file', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/c.ts': `import { Holder } from './types.js';
export function castInPlace(): void {
  const h = new Holder();
  /** @type {import('./types.js').Other} */ (h.tool).run();
}
`,
    });

    await expectEdges(
      dir,
      [
        ...TYPES_CALLS,
        'POTENTIAL_CALL src/c.ts:castInPlace -> src/types.ts:Holder',
        'POTENTIAL_CALL src/c.ts:castInPlace -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('reads the name as what hides it: a local or a callback parameter over a destructured parameter', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Holder, Maker, Other } from './types.js';
interface Fake { make(): Other }
export function underABlockConstant({ tool }: Holder, o: Other): void { void tool; { const tool = o; tool.run(); } }
export function underACallbackParameter({ tool }: Holder, list: unknown[]): void { void tool; list.forEach((tool) => { (tool as Other).run(); tool.run(); }); }
export function underALoopConstant({ tool }: Holder, list: unknown[]): void { void tool; for (const tool of list) { tool.run(); } }
export function rootOfTwoLocals(k: Fake, j: Maker): void { for (const m = k, t = m.make(); ;) { const m = j; void m; t.run(); break; } }
export function nestedKeys(h: Holder): void { const { maker: { make: mk }, maker: { holder } } = h; void mk; void holder; }
export function nestedPath(m: { holder: Holder }): void { void m; }
export function fourDeep(m: Maker): void { const a = m; const b = a; const c = b; const d = c; d.make(); }
export function fiveDeep(m: Maker): void { const a = m; const b = a; const c = b; const d = c; const e = d; e.make(); }
export function inParentheses(m: Maker): void { const s = (m); s.make(); }
export function sureOfIt(m: Maker): void { const s = m!; s.make(); }
`,
      'src/deep.ts': `import type { Holder } from './types.js';
export class Outer { inner!: Inner; }
export class Inner { holder!: Holder; }
export function twoKeys(o: Outer): void { const { inner: { holder } } = o; holder.tool.run(); }
export function twoKeysInAParameter({ inner: { holder } }: Outer): void { holder.maker.make(); }
`,
      // Does not compile (each is read before it is set); it must still be indexed.
      'src/cycle.ts': `import type { Maker } from './types.js';
export function cycle(m: Maker): void { const a: any = b; const b = a2; const a2 = b; b.make(); void m; void a; }
`,
    });

    await expectEdges(
      dir,
      [
        ...TYPES_CALLS,
        'POTENTIAL_CALL src/deep.ts:twoKeys -> ' + RUN,
        'POTENTIAL_CALL src/deep.ts:twoKeysInAParameter -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:fourDeep -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:inParentheses -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:rootOfTwoLocals -> src/use.ts:Fake.make',
        'POTENTIAL_CALL src/use.ts:sureOfIt -> src/types.ts:Maker.make',
        'POTENTIAL_CALL src/use.ts:underABlockConstant -> src/types.ts:Other.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });
});

// ---------------------------------------------------------------------------
// R-20 (L9-THIS). `const that = this` is usually written so that a function
// with a `this` of its own can still reach the class's. The constant was read
// where the call is, so inside such a function the `this` it was set from was
// that function's and the resolver refused: the s68 diagnosis measured 158
// pairs with no edge in mast, in object-literal methods and getters, function
// expressions and nested function declarations.
// ---------------------------------------------------------------------------
describe('a constant set from `this` (R-20)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('this-constant');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads `this` where the constant is declared, not where it is used', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Tool { run(): void {} }
export class Holder { tool!: Tool; }
`,
      'src/use.ts': `import type { Holder } from './types.js';
export class User {
  holder!: Holder;
  own(): void {}
  static ownStatic(): void {}
  plain(): void { const that = this; that.own(); }
  inArrow(): void { const that = this; const f = (): void => { that.own(); }; f(); }
  inFunction(): void { const that = this; function f() { that.own(); } f(); }
  inCallback(): void { const that = this; [1].forEach(function () { that.own(); }); }
  throughAField(): void { const that = this; function f() { that.holder.tool.run(); } f(); }
  fieldReadAtTheDeclaration(): void { const h = this.holder; function f() { h.tool.run(); } f(); }
  inObjectMethod(): void { const that = this; const o = { m() { that.own(); } }; o.m(); }
  inObjectGetter(): void { const that = this; const o = { get g() { that.holder.tool.run(); return 1; } }; void o.g; }
  arrowInAFunction(): void { const that = this; function f() { [1].forEach(() => that.own()); } f(); }
  inAFieldArrow = (): void => { const that = this; function f() { that.own(); } f(); };
  static inAStatic(): void { const that = this; [1].forEach(function () { that.ownStatic(); }); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:User -> src/use.ts:User.own',
        'POTENTIAL_CALL src/use.ts:User.arrowInAFunction -> src/use.ts:User.own',
        'POTENTIAL_CALL src/use.ts:User.fieldReadAtTheDeclaration -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.inAStatic -> src/use.ts:User.ownStatic',
        'POTENTIAL_CALL src/use.ts:User.inArrow -> src/use.ts:User.own',
        'POTENTIAL_CALL src/use.ts:User.inCallback -> src/use.ts:User.own',
        'POTENTIAL_CALL src/use.ts:User.inFunction -> src/use.ts:User.own',
        'POTENTIAL_CALL src/use.ts:User.inObjectGetter -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.inObjectMethod -> src/use.ts:User.own',
        'POTENTIAL_CALL src/use.ts:User.plain -> src/use.ts:User.own',
        'POTENTIAL_CALL src/use.ts:User.throughAField -> src/types.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the `this` the constant was set from is not the class’s', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Tool { run(): void {} }
export class Holder { tool!: Tool; }
`,
      'src/use.ts': `import type { Holder } from './types.js';
export class User {
  holder!: Holder;
  own(): void {}
  declaredInANestedFunction(): void { function f() { const that = this; that.own(); } f(); }
  declaredInACallback(): void { [1].forEach(function () { const that = this; that.own(); }); }
  letIsNotRead(): void { let that = this; function f() { that.own(); } f(); }
  reassigned(o: User): void { let that = this; that = o; function f() { that.holder.tool.run(); } f(); }
}
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });
});

// ---------------------------------------------------------------------------
// R-27 (L9-ELEM/FOROF). A call on an element of an array, and on a for-of
// variable, is a call on the element type the annotation writes. The s68
// diagnosis measured ELEM 311, ELEM2 78 and FOROF 472 pairs with no edge in
// mast: `a[i]` is a computed receiver the chain parser refused, and a for-of
// variable was declared with no source at all.
// ---------------------------------------------------------------------------
describe('an element of a written array type (R-27)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('array-element');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads `a[i]` and a for-of variable as the element the annotation names', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Tool { run(): void {} }
export class Holder { tool!: Tool; }
`,
      'src/use.ts': `import type { Holder, Tool } from './types.js';
export class User {
  tools!: Tool[];
  holders!: Holder[];
  fromAParameter(tools: Tool[]): void { tools[0].run(); }
  fromAField(): void { this.tools[0].run(); }
  aChain(holders: Holder[]): void { holders[0].tool.run(); }
  aFieldChain(): void { this.holders[0].tool.run(); }
  readonlyArray(others: readonly Tool[]): void { others[0].run(); }
  genericArray(more: Array<Tool>): void { more[0].run(); }
  readonlyGenericArray(more: ReadonlyArray<Tool>): void { more[0].run(); }
  aConstantFromAnElement(tools: Tool[]): void { const first = tools[0]; first.run(); }
  aConstantChainFromAnElement(holders: Holder[]): void { const first = holders[0]; first.tool.run(); }
  forOfAParameter(tools: Tool[]): void { for (const t of tools) t.run(); }
  forOfAField(): void { for (const t of this.tools) t.run(); }
  forOfAChain(holders: Holder[]): void { for (const o of holders) o.tool.run(); }
  forOfALet(tools: Tool[]): void { for (let t of tools) t.run(); }
}
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:User.aChain -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.aConstantChainFromAnElement -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.aConstantFromAnElement -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.aFieldChain -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.forOfAChain -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.forOfAField -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.forOfALet -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.forOfAParameter -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.fromAField -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.fromAParameter -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.genericArray -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.readonlyArray -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:User.readonlyGenericArray -> src/types.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where no written array type says what the element is', async () => {
    writeFiles(dir, {
      'src/types.ts': `export class Tool { run(): void {} }
export class Other { run(): void {} }
`,
      'src/use.ts': `import type { Tool } from './types.js';
interface Pair { left: Tool[] }
export class User {
  tools!: Tool[];
  fromALocal(): void { const tools = this.tools; tools[0].run(); }
  fromACall(): void { make()[0].run(); }
  aUnionElement(pair: (Tool | Other)[]): void { pair[0].run(); }
  aPrimitiveElement(names: string[]): void { names[0].toFixed(); }
  keyed(pair: Pair): void { for (const k in pair.left) k.toFixed(); }
  nested(tools: Tool[][]): void { tools[0][0].run(); }
}
function make(): Tool[] { return []; }
`,
    });

    await expectEdges(dir, ['POTENTIAL_CALL src/use.ts:User.fromACall -> src/use.ts:make'], ['POTENTIAL_CALL']);
  });
});

// ---------------------------------------------------------------------------
// R-24 (L9-NS), the half the s68 diagnosis calls NS-H: a chain whose head is a
// namespace import. `ns.T` read as an annotation already resolved; `ns.Tool.s()`,
// `new ns.Tool().run()` and `ns.holder.tool.run()` did not, because a chain was
// not allowed to start at a module and `new ns.X()` named no class to a local.
// ---------------------------------------------------------------------------
describe('a chain whose head is a namespace import (R-24)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('namespace-chain');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the first member as a name of the module and the call as one on it', async () => {
    writeFiles(dir, {
      'src/mod.ts': `export class Tool {
  static create(): Tool { return new Tool(); }
  run(): void {}
}
export class Holder { tool: Tool = new Tool(); }
export const holder: Holder = new Holder();
export const flag: Tool = new Tool();
`,
      'src/use.ts': `import * as ns from './mod.js';
export function aStaticMethod(): void { ns.Tool.create(); }
export function aNewChain(): void { new ns.Tool().run(); }
export function aNewConstant(): void { const t = new ns.Tool(); t.run(); }
export function aConstantChain(): void { ns.holder.tool.run(); }
export function aConstantOfTheModule(): void { ns.flag.run(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/mod.ts:Holder -> src/mod.ts:Tool',
        'POTENTIAL_CALL src/mod.ts:Tool.create -> src/mod.ts:Tool',
        'POTENTIAL_CALL src/use.ts:aConstantChain -> src/mod.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aConstantOfTheModule -> src/mod.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aNewChain -> src/mod.ts:Tool',
        'POTENTIAL_CALL src/use.ts:aNewChain -> src/mod.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aNewConstant -> src/mod.ts:Tool',
        'POTENTIAL_CALL src/use.ts:aNewConstant -> src/mod.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aStaticMethod -> src/mod.ts:Tool.create',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the name is not the namespace import at the call', async () => {
    writeFiles(dir, {
      'src/mod.ts': `export class Tool { run(): void {} }
`,
      'src/use.ts': `import * as ns from './mod.js';
interface Fake { Tool: { run(): void } }
export function shadowedByAParameter(ns: Fake): void { ns.Tool.run(); }
export function shadowedByALocal(): void { const ns = { Tool: { run(): void {} } }; ns.Tool.run(); }
export function shadowedInACallback(): void { [1].forEach((ns: Fake) => { ns.Tool.run(); }); }
export function aNameTheModuleDoesNotExport(): void { ns.missing.run(); }
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });
});

// ---------------------------------------------------------------------------
// R-21 (L9-CAST). `const x = e as C` states the constant's type: the compiler
// names C's member, and the s68 diagnosis measured 124 such pairs with no edge
// in mast. The cast was not unwrapped, so the constant had no source to read.
// ---------------------------------------------------------------------------
describe('a constant set from a TypeScript cast (R-21)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('cast-constant');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is read as the type the cast names', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import { Other } from './types.js';
export function fromUnknown(e: unknown): void { const x = e as Other; x.run(); }
export function fromACastOfACast(e: unknown): void { const x = e as unknown as Other; x.run(); }
export async function awaited(e: unknown): Promise<void> { const x = (await e) as Other; x.run(); }
export function toAUnion(e: unknown): void { const x = e as Other | undefined; x!.run(); }
export function toAPrimitive(n: unknown): void { const x = n as number; x.toFixed(); }
export function toAnUnsafeCast(h: unknown): void { const y = h as any; y.run(); }
`,
    });

    await expectEdges(
      dir,
      [
        ...TYPES_CALLS,
        'POTENTIAL_CALL src/use.ts:fromUnknown -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:fromACastOfACast -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:awaited -> src/types.ts:Other.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });
});
