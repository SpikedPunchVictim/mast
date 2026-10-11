import { Other } from './types';

function makeOther(): Other { return new Other(); }

// D189, a constant set to a call.
export * from './constants';
export const made = makeOther();
