import { Other } from './types';

function wrap<T>(f: T): T { return f; }

// D189, the function side: `make` is this file's constant, not the function behind the star.
export * from './makers';
export const make = wrap((): Other => new Other());
