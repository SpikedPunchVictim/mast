import type { Holder, Tool } from './types';

// An element of an array whose annotation writes the element type: `a[i]`, a
// for-of over it, and a constant set from one (R-27).
export class Service {
  tools: Tool[] = [];
  holders: Holder[] = [];

  fromAParameter(tools: Tool[]): void { tools[0].run(); }
  fromAField(): void { this.tools[0].run(); }
  aChain(holders: Holder[]): void { holders[0].tool.run(); }
  readonlyArray(more: readonly Tool[]): void { more[0].run(); }
  genericArray(more: Array<Tool>): void { more[0].run(); }
  aConstantFromAnElement(tools: Tool[]): void { const first = tools[0]; first.run(); }
  forOfAParameter(tools: Tool[]): void { for (const t of tools) t.run(); }
  forOfAField(): void { for (const o of this.holders) o.tool.run(); }

  // No edge: what `tools` is here is not written on the array `this.tools`.
  fromALocal(): void { const tools = this.tools; tools[0].run(); }
}
