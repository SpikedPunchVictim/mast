import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ResolvedConfig } from '../store/config.js';
import type { ToolResult } from './capture-server.js';
import { configForRoot } from './roots.js';
import type { ServedRoot, ServedRoots } from './served-roots.js';
import type { Turns } from './turns.js';

/** Indexes itself, whatever the working tree holds. */
const INDEXES_ITSELF = 'mast_reindex';

/** Tools that read files, symbols and text and no link between them, so they need not wait for the links. */
export const READS_NO_LINKS: ReadonlySet<string> = new Set(['mast_search', 'mast_exports', 'mast_project_skeleton']);

const BEHIND =
  'mast: this answer may miss recent changes. The index is still catching up with the files on disk; ask again in a moment, or call mast_reindex to wait for it.';

export interface RootRoutingOptions {
  /** The checkout the server runs in, which a call without `root` asks about. */
  readonly home: ServedRoot;
  readonly homeConfig: ResolvedConfig;
  readonly others: ServedRoots;
  readonly turns: Turns;
}

/** Registers every tool of `home` with an optional `root`, and answers each call from the checkout it names (ADR 024, T-8). */
export function registerRoutedTools(server: McpServer, options: RootRoutingOptions): void {
  const root = z.string().optional().describe(
    'Checkout to ask about: an absolute path in this repository or one of its git worktrees. Pass it when you work in a worktree the server was not started in. Default: the checkout the server was started in.',
  );
  for (const [name, tool] of options.home.tools) {
    server.tool(name, tool.description, { ...tool.schemaShape, root }, async ({ root: asked, ...args }) => {
      // To the end of the answer: what a round leaves waiting is handed to the
      // background as the round ends, which would then hold the lock this
      // question needs to link the files it asks about (T-20). Not around
      // opening another checkout, which can wait for that background to end.
      const answer = (from: ServedRoot): Promise<ToolResult> => options.turns.awaited(async () => {
        const current = name === INDEXES_ITSELF || (await from.beforeQuery(READS_NO_LINKS.has(name) ? 'files' : 'links'));
        const handler = from.tools.get(name)?.handler;
        if (handler === undefined) throw new Error(`no tool named ${name}`);
        const result = await handler(args);
        return current ? result : withNote(result, BEHIND);
      });
      const config = asked === undefined ? options.homeConfig : configForRoot(options.homeConfig, asked);
      const result = await (config === options.homeConfig ? answer(options.home) : options.others.use(config, answer));
      return { content: [...result.content] };
    });
  }
}

/** Beside the answer, not in it: some tools answer with an array, which has no place for a field. */
function withNote(result: ToolResult, note: string): ToolResult {
  return { content: [...result.content, { type: 'text', text: note }] };
}
