import type { Both, Chain, Either, Mapped, ObjectLast, Open, OutsideFirst, OverAlias, Picked, Plain, Swapped, Third, Two, TwoSwapped, WithObject, Wrapped } from './types';

export function plain(this: Plain): void { this.shared(); }
export function chain(this: Chain): void { this.own(); }
export function wrapped(this: Wrapped): void { this.shared(); }
// A member two parts declare is read from the part written first. For an intersection the
// compiler has the call at each part's declaration, so `both`, `swapped`, `overAlias` and
// `param` each lack one pair; for an interface with two parents it has the first only.
export function both(this: Both): void { this.shared(); this.more(); this.own(); }
export function swapped(this: Swapped): void { this.shared(); }
export function two(this: Two): void { this.shared(); }
export function twoSwapped(this: TwoSwapped): void { this.shared(); }
export function overAlias(this: OverAlias): void { this.shared(); this.more(); }
export function param(c: Both): void { c.shared(); }
export function objectLast(this: ObjectLast): void { this.third(); }

// No edge is stored for the calls below. The member is declared by a part with no row
// (an object type), or a part before the one that declares it could not be read.
export function withObject(this: WithObject): void { this.shared(); }
export function local(this: ObjectLast): void { this.local(); }
export function mapped(this: Mapped): void { this.shared(); }
export function picked(this: Picked): void { this.shared(); }
export function open(this: Open<Third>): void { this.shared(); }
export function outsideFirst(this: OutsideFirst): void { this.shared(); }

// A union whose members each declare the member: an edge to each, marked as one of two.
export function either(this: Either): void { this.shared(); }

// No edge for these either: the member is the library's, or the name is a value's.
import { Named } from './types';
import type { DateAliasFirst, DatedFirst } from './types';
export function datedFirst(this: DatedFirst): number { return this.getTime(); }
export function dateAliasFirst(this: DateAliasFirst): number { return this.getTime(); }
export function named(): number { return Named.create(); }
export function namedTyped(n: Named): void { n.run(); }
