import { Ctr, Deferred, Tool } from './types';

export const made = new Tool();
export const deferred = new Deferred();
export const viaCtr = new Ctr();

// A constant and a type of one name.
export const Shape = new Tool();
export interface Shape { extra(): void }
