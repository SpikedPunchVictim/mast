// The types a receiver is read through when its declared type is an alias (checker-widening s22).
export interface Base { shared(): void; own(): void }
export interface Extra { shared(): void; more(): void }
export interface Third { third(): void }

export type Plain = Base;
export type Chain = Plain;
export type Wrapped = Readonly<Base>;
export type Both = Base & Extra;
export type Swapped = Extra & Base;
export type WithObject = { shared(): void } & Base;
export type ObjectLast = Third & { local(): void };
export type Mapped = { [K in 'shared']: () => void } & Base;
export type Picked = Pick<Extra, 'more'> & Base;
export type Either = Base | Extra;
export type Open<T> = T & Base;

export interface Two extends Base, Extra {}
export interface TwoSwapped extends Extra, Base {}
// `Error` is the library's and has no row; a member is not looked for past it.
export interface OutsideFirst extends Error, Base {}
export interface OverAlias extends Both { last(): void }

// A parent with no row above the receiver's own parent: `Date` declares `getTime`, and the
// call is the library's, not `Timed.getTime`.
export interface Timed { getTime(): number }
export interface Dated extends Date {}
export interface DatedFirst extends Dated, Timed {}
export type DateAlias = Date;
export type DateAliasFirst = DateAlias & Timed;

// A value and a type alias of one name: `Named.create()` is the object's, not `Real.create`.
export class Real { static create(): Real { return new Real(); } run(): void {} }
export const Named = { create(): number { return 1; } };
export type Named = Real;
