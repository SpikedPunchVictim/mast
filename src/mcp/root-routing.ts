import { isDeepStrictEqual } from 'node:util';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { isIndexRunInFlight } from '../indexer/index.js';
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

const EMPTY_AND_INDEXING =
  'mast: nothing is indexed yet, so this says nothing about the code. The index is being built; ask again in a moment.';

const EMPTY =
  'mast: nothing is indexed, so this says nothing about the code. Call mast_reindex, and if the index is still empty, check that this is the right checkout (pass `root` for another) and what mast.config.json includes.';

export interface RootRoutingOptions {
  /** The checkout the server runs in, which a call without `root` asks about. */
  readonly home: ServedRoot;
  readonly homeConfig: ResolvedConfig;
  /**
   * The settings `home` would be started with now, read for each question. Once
   * they differ from `homeConfig`, `home` is asked nothing more, and `others`
   * serves its checkout with the new ones (D374). Default: they never change.
   */
  readonly readSettings?: () => ResolvedConfig;
  readonly others: ServedRoots;
  readonly turns: Turns;
  /** Whether this process is indexing. Default: {@link isIndexRunInFlight}. */
  readonly isIndexing?: () => boolean;
}

/** Registers every tool of `home` with an optional `root`, and answers each call from the checkout it names (ADR 024, T-8). */
export function registerRoutedTools(server: McpServer, options: RootRoutingOptions): void {
  const root = z.string().optional().describe(
    'Checkout to ask about: an absolute path in this repository or one of its git worktrees. Pass it when you work in a worktree the server was not started in. Default: the checkout the server was started in.',
  );
  let homeConfig = options.homeConfig;
  const settingsNow = (): ResolvedConfig => {
    const read = options.readSettings?.() ?? homeConfig;
    if (!isDeepStrictEqual(read, homeConfig)) homeConfig = read;
    return homeConfig;
  };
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
        if (!current) return withNote(result, BEHIND);
        if (!isFromEmptyIndex(result)) return result;
        return withNote(result, (options.isIndexing ?? isIndexRunInFlight)() ? EMPTY_AND_INDEXING : EMPTY);
      });
      const settings = settingsNow();
      const config = asked === undefined ? settings : configForRoot(settings, asked);
      const result = await (config === options.homeConfig && options.home.isOnDisk() ? answer(options.home) : options.others.use(config, answer));
      return { content: [...result.content] };
    });
  }
}

/** Quotes inside an answer's strings are escaped, so source that has this text is not taken for the field. */
function isFromEmptyIndex(result: ToolResult): boolean {
  return result.content[0]?.text.includes('"index_empty":true') === true;
}

/** Beside the answer, not in it: some tools answer with an array, which has no place for a field. */
function withNote(result: ToolResult, note: string): ToolResult {
  return { content: [...result.content, { type: 'text', text: note }] };
}
