import type { Alone, Ctx, Exec, Load, Maybe, WithAlone, WithObject } from './types';

export function onThis(this: Exec | Load): string { return this.getNode(); }
export function onParam(c: Exec | Load | null): string | undefined { return c?.getNode(); }
export function alias(this: Ctx): string { return this.getNode(); }
export function maybe(c: Maybe): string | undefined { return c?.getNode(); }
export class Holder {
  constructor(private readonly ctx: Exec | Load) {}
  viaField(): string { return this.ctx.getNode(); }
}

// The members declare the method each for itself: an edge to each, stored as one of two
// (checker-widening step 2). The compiler has the call at both.
export function ownEach(this: Exec | Load): void { this.own(); }
export function ownAlias(this: Ctx): void { this.own(); }
export function another(this: Exec | Alone): string { return this.getNode(); }
export function anotherAlias(this: WithAlone): string { return this.getNode(); }
// No edge: one member is an object type, which has no row.
export function objectAlias(this: WithObject): string { return this.getNode(); }
// Narrowed before the call: the compiler has `Exec.run` and so has no pair the union gives.
export function narrowed(c: Exec | Load): void { if ('run' in c) c.run(); }
// Narrowed before a call of a method both declare: the compiler has `Exec.own` alone. The
// receiver is tested before the call, so there is no edge, where one to `Load.own` would be wrong.
export function narrowedOwn(c: Exec | Load): void { if ('run' in c) c.own(); }
export function narrowedAlias(c: Ctx): void { if ('run' in c) c.own(); }
