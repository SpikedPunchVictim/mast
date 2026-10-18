import type { Tool } from './types';

// The declaration is in another module. The compiler reads the callback
// parameter from here; mast does not, and stores no edge (R-25).
export function importedWith(tool: Tool, done: (t: Tool) => void): void {
  done(tool);
}
