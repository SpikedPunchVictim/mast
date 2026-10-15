import type { Context, Holder } from './types';

// A constant with no annotation, read as the expression it was set from.
export function fromACall(h: Holder): void { const t = h.make(); t.run(); }
export async function fromAnAwait(h: Holder): Promise<void> { const t = await h.later(); t.run(); }
export function fromAField(c: Context): void { const h = c.holder; h.tool.run(); }
export function fromAConstant(c: Context): void { const h = c.holder; const t = h.tool; t.run(); }

// A destructured name, read as the member of that name.
export function destructured(c: Context): void { const { holder: { tool } } = c; tool.run(); }
export function inTheParameter({ holder }: Context): void { holder.make(); }

class Service {
  constructor(private readonly ctx: Context) {}
  fromThis(): void { const { holder } = this.ctx; holder.tool.run(); }
}
export function service(c: Context): Service { return new Service(c); }

// No edge for these, by design: a `let`, and a name the pattern gives a default.
export function reassignable(h: Holder): void { let t = h.tool; t.run(); }
export function defaulted(c: Context, h: Holder): void { const { holder = h } = c as Partial<Context>; holder.tool.run(); }
