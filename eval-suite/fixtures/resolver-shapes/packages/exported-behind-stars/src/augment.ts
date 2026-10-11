import { Other } from './types';

// D192: an overload of `make` that only this file declares.
declare module './makers' {
  function make(a: number): Other;
}
export {};
