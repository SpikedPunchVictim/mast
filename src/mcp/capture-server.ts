import type { ZodRawShape } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

interface TextBlock {
  readonly type: 'text';
  readonly text: string;
}

export type ToolResult = { readonly content: readonly [TextBlock, ...TextBlock[]] };

export type ToolHandler = (args: Record<string, unknown>) => Promise<ToolResult>;

export interface CapturedTool {
  readonly description: string;
  readonly schemaShape: ZodRawShape;
  readonly handler: ToolHandler;
}

/**
 * Structural stand-in for `McpServer` that records each tool's zod schema
 * shape and handler instead of opening a real MCP transport.
 *
 * `registerAllTools` only ever calls the 4-argument
 * `tool(name, description, schemaShape, handler)` overload — every
 * `registerXTool` in `mcp/tools/*.ts` uses exactly this call shape, and
 * `mcp/tools/__tests__/tools.test.ts`'s `createMockServer` already narrows
 * the same way to unit-test handlers without a transport. `as unknown as
 * McpServer` is the one pre-approved narrowing for this file (task brief,
 * "Capture-server dispatch") — `capture` is not, and never claims to be, a
 * real `McpServer`; it implements only the single method every register
 * function calls.
 */
export function createCaptureServer(): { readonly server: McpServer; readonly tools: ReadonlyMap<string, CapturedTool> } {
  const tools = new Map<string, CapturedTool>();
  const capture = {
    tool(name: string, description: string, schemaShape: ZodRawShape, handler: ToolHandler): void {
      tools.set(name, { description, schemaShape, handler });
    },
  };
  return { server: capture as unknown as McpServer, tools };
}
