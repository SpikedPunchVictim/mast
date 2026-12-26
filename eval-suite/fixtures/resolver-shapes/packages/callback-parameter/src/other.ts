import type { Tool } from './types';

// The declaration is in another module from the call. What it writes for its
// parameters is stored on this row, and read when that call's edge is placed
// (R-25).
export function importedWith(tool: Tool, done: (t: Tool) => void): void {
  done(tool);
}
