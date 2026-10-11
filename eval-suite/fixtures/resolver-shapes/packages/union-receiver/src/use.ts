import type { Alone, Ctx, Exec, Load, Maybe, WithAlone, WithObject } from './types';

export function onThis(this: Exec | Load): string { return this.getNode(); }
export function onParam(c: Exec | Load | null): string | undefined { return c?.getNode(); }
export function alias(this: Ctx): string { return this.getNode(); }
export function maybe(c: Maybe): string | undefined { return c?.getNode(); }
export class Holder {
  constructor(private readonly ctx: Exec | Load) {}
  viaField(): string { return this.ctx.getNode(); }
}

// No edge for these. The members declare the method each for itself (the compiler has
// the call at both), or one of them is an object type, which has no row.
export function ownEach(this: Exec | Load): void { this.own(); }
export function ownAlias(this: Ctx): void { this.own(); }
export function another(this: Exec | Alone): string { return this.getNode(); }
export function anotherAlias(this: WithAlone): string { return this.getNode(); }
export function objectAlias(this: WithObject): string { return this.getNode(); }
// Narrowed before the call: the compiler has `Exec.run` and so has no pair the union gives.
export function narrowed(c: Exec | Load): void { if ('run' in c) c.run(); }
