import { fromACall, holder, inferred, later, make, shared, typed } from './types';

// What a function declares it returns.
export function direct(): void { make().run(); }
export async function awaited(): Promise<void> { (await later()).run(); }
export function thenAField(): void { holder().tool.run(); }
export function aConstant(): void { const t = make(); t.run(); }

// A constant another file exports, by `new` and by its annotation.
export function constructed(): void { shared.run(); }
export function annotated(): void { typed.tool.run(); }

// No edge for these, by design: a return type nobody wrote, and a constant set from a call.
export function notSaid(): void { inferred().run(); }
export function setFromACall(): void { fromACall.run(); }
