import { Tool } from './types';
import type { Holder, Other } from './types';
import { importedWith } from './other';

// A callback parameter with no annotation takes its type from the declaration
// of the function it is passed to: `withTool(t, (x) => x.run())` makes `x` a
// `Tool` because `withTool` writes `done: (t: Tool) => void` (R-25).
function withTool(tool: Tool, done: (t: Tool) => void): void { done(tool); }
function withTwo(n: number, done: (t: Tool) => void): void { void n; done(new Tool()); }
const withConst = (tool: Tool, done: (t: Tool) => void): void => { done(tool); };

export class Runner {
  runAll(cb: (t: Tool) => void): void { cb(new Tool()); }
  use(): void { this.runAll((t) => t.run()); }
}

interface Runnable { each(cb: (t: Tool) => void): void }
export function throughAnInterface(r: Runnable): void { r.each((t) => t.run()); }

export function aFunctionCall(): void { withTool(new Tool(), (t) => t.run()); }
export function aSecondParameter(): void { withTwo(1, (t) => t.run()); }
export function aConstCall(): void { withConst(new Tool(), (t) => t.run()); }
export function aFunctionExpression(t: Tool): void { withTool(t, function (x) { x.run(); }); }

// Read from the declaration in the other module, which is why it stores what
// it writes for its parameters on its own row (F1).
export function imported(): void { importedWith(new Tool(), (t) => t.run()); }

// No edge: the type is the callee's type parameter, which mast does not infer.
function generic<T>(t: T, done: (t: T) => void): void { done(t); }
export function aGenericParameter(t: Tool): void { generic(t, (x) => x.run()); }

// No edge: the parameter is written as a union, which names no one type here.
function unioned(done: ((t: Tool) => void) | undefined): void { done?.(new Tool()); }
export function aUnionAnnotation(): void { unioned((t) => t.run()); }

// A parameter with an annotation of its own keeps it; its neighbour takes the
// callee's.
function twoCallbacks(a: (t: Tool) => void, b: (t: Other) => void): void { a(new Tool()); b({ run(): void {} }); }
export function annotatedWins(): void { twoCallbacks((t) => t.run(), (t: Other) => t.run()); }

export function aHolder(h: Holder): void { withTool(h.tool, (t) => t.run()); }

// An array method's callback parameter takes the element type the receiver's
// annotation writes, in each of the four written array forms (R-26).
export function fromAParameter(tools: Tool[]): void { tools.forEach((t) => t.run()); }
export function aReadonlyParameter(tools: readonly Tool[]): void { tools.some((t) => t.run() !== undefined); }
export function anArrayOfName(tools: Array<Tool>): void { tools.every((t) => t.run() !== undefined); }
export function aReadonlyArrayOfName(tools: ReadonlyArray<Tool>): void { tools.find((t) => t.run() !== undefined); }

// A field and a constructor parameter property are the other two places the
// element type is written.
export class Toolbox {
  tools: Tool[] = [];
  each(): void { this.tools.forEach((t) => t.run()); }
}

export class ToolBag {
  constructor(private readonly tools: Tool[]) {}
  each(): void { this.tools.forEach((t) => t.run()); }
}

// No edge: a Set's callback parameter is the value it holds, which is the type
// argument E carries and this reads nowhere (R-22).
export function aSet(tools: Set<Tool>): void { tools.forEach((t) => t.run()); }

// A `.then` callback takes what the `Promise<X>` receiver is declared to hold
// (P).
export function thenFromAParameter(p: Promise<Tool>): void { void p.then((t) => t.run()); }

export class Pending {
  ready!: Promise<Tool>;
  each(): void { void this.ready.then((t) => t.run()); }
}
