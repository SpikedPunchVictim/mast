import { Holder, type Context } from './types';

class Service {
  constructor(private readonly ctx: Context, private readonly holder: Holder) {}
  fieldOfField(): void { this.ctx.holder.tool.run(); }
  interfaceProperty(): void { this.ctx.port.open(); }
  parameterProperty(): void { this.holder.port.open(); }
  getter(): void { this.holder.current.run(); }
  madeByNew(): void { this.holder.made.run(); }
}

export function ofParameter(h: Holder): void { h.tool.run(); }
export function optional(h: Holder | undefined): void { h?.port.open(); }
export function asserted(c: Context): void { (c.holder!).tool.run(); }
export function ofStatic(): void { Holder.shared.tool.run(); }
export function ofNew(c: Context): void { new Holder(c.port, undefined).tool.run(); }
export function service(c: Context, h: Holder): Service { return new Service(c, h); }

// A call in the chain, read by the return type the method declares.
export function afterCall(h: Holder): void { h.make().run(); }
export async function afterAwait(h: Holder): Promise<void> { (await h.later()).run(); }
export function afterThis(h: Holder): void { h.self().make().run(); }
export function afterStatic(c: Context): void { Holder.create(c).tool.run(); }

// No edge for these, by design: a member declared with a union of two, an element of an
// array, and a call to a method that declares no return type.
export function union(h: Holder): void { (h.either as { run(): void }).run(); }
export function element(h: Holder): void { h.list[0]?.run(); }
export function afterInferred(h: Holder): void { h.inferred().run(); }
