import { rmSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../../graph/db.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import { configFor, indexFull, makeProject, writeFiles } from '../../../indexer/__tests__/graph-fixture.js';
import type { AppContext } from '../../context.js';
import { MAX_OTHER_DECLARATIONS } from '../_helpers.js';
import { registerCallersTool } from '../callers.js';
import { registerRenameImpactTool } from '../rename-impact.js';

// ---------------------------------------------------------------------------
// D331. Several files can declare one name, and a tool asked for its callers
// with no file named answers for the first. "0 verified callers" is then true
// of a fixture and read as true of the function the caller meant.
// ---------------------------------------------------------------------------

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: [{ type: string; text: string }] }>;

interface Answer {
  readonly verified_callers: readonly { readonly caller_symbol: string }[];
  readonly answered_for?: string;
  readonly other_declarations?: readonly { readonly file_path: string; readonly line: number; readonly verified_count: number }[];
  readonly other_declarations_total?: number;
}

const crowd = Object.fromEntries(
  Array.from({ length: MAX_OTHER_DECLARATIONS + 2 }, (_, i) => [`src/crowd/${String(i).padStart(2, '0')}.ts`, 'export function crowded(): void {}\n']),
);

const FILES = {
  ...crowd,
  'src/a-fixture.ts': 'export function register(): void {}\n',
  'src/m-other.ts': 'export function register(): void {}\n',
  'src/z-real.ts': '\nexport function register(): void {}\nexport class Only { run(): void {} }\nexport interface Only { extra: string }\n',
  'src/use.ts': `import { register } from './z-real.js';
import { crowded } from './crowd/21.js';
export function one(): void { register(); }
export function two(): void { register(); }
export function three(): void { crowded(); }
`,
};

describe.each(['mast_callers', 'mast_rename_impact'])('%s, asked for a name several files declare (D331)', (tool) => {
  let dir: string;
  let db: Db;
  let ask: (args: Record<string, unknown>) => Promise<Answer>;

  beforeEach(async () => {
    dir = makeProject('other-declarations');
    writeFiles(dir, FILES);
    await indexFull(dir);
    const config = configFor(dir);
    db = openDatabase(config.resolved_state_dir);
    const ctx: AppContext = { db, chunkStore: new SqliteChunkStore(db), config, sessionId: 'test-session' };
    const handlers = new Map<string, ToolHandler>();
    // mast-assertion-rule-allow: a four-line stand-in for the SDK server that
    // records handlers, the same seam tools.test.ts uses.
    const server = {
      tool(name: string, _description: string, _schema: unknown, handler: ToolHandler) {
        handlers.set(name, handler);
      },
    } as unknown as McpServer;
    registerCallersTool(server, ctx);
    registerRenameImpactTool(server, ctx);
    ask = async (args) => {
      const handler = handlers.get(tool);
      if (handler === undefined) throw new Error(`tool ${tool} is not registered`);
      return JSON.parse((await handler(args)).content[0].text) as Answer;
    };
  });

  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  it('says which file it answered for, and lists the others with the most called first', async () => {
    const answer = await ask({ symbol: 'register' });

    expect(answer.verified_callers).toEqual([]);
    expect(answer.answered_for).toBe('src/a-fixture.ts');
    expect(answer.other_declarations).toEqual([
      { file_path: 'src/z-real.ts', line: 2, verified_count: 2 },
      { file_path: 'src/m-other.ts', line: 1, verified_count: 0 },
    ]);
  });

  it('says nothing of the others when the file was named', async () => {
    const answer = await ask({ symbol: 'register', file_path: 'src/z-real.ts' });

    expect(answer.verified_callers).toHaveLength(2);
    expect(answer).not.toHaveProperty('answered_for');
    expect(answer).not.toHaveProperty('other_declarations');
  });

  it('says nothing for a name one file declares twice', async () => {
    const answer = await ask({ symbol: 'Only' });

    expect(answer).not.toHaveProperty('answered_for');
    expect(answer).not.toHaveProperty('other_declarations');
  });

  it('cuts a long list after its most called entries and gives the whole number', async () => {
    const answer = await ask({ symbol: 'crowded' });

    expect(answer.other_declarations).toHaveLength(MAX_OTHER_DECLARATIONS);
    expect(answer.other_declarations?.[0]).toEqual({ file_path: 'src/crowd/21.ts', line: 1, verified_count: 1 });
    expect(answer.other_declarations_total).toBe(MAX_OTHER_DECLARATIONS + 1);
  });
});
