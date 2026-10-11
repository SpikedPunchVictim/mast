import { Other } from './types';

// D189: `made` is this file's own, and the star does not supply it as well.
export * from './constants';
export const made = { tool: new Other() };
