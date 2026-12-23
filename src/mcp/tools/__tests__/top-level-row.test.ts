import { rmSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FILE_TOP_LEVEL } from '../../../ast/types.js';
import { openDatabase, type Db } from '../../../graph/db.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import { configFor, indexFull, makeProject, writeFiles } from '../../../indexer/__tests__/graph-fixture.js';
import type { AppContext } from '../../context.js';
import { registerCallersTool } from '../callers.js';
import { registerDependenciesTool } from '../dependencies.js';
import { registerExportsTool } from '../exports.js';
import { registerOutlineTool } from '../outline.js';
import { registerProjectSkeletonTool } from '../project-skeleton.js';
import { registerRenameImpactTool } from '../rename-impact.js';
import { registerSearchTool } from '../search.js';
import { registerSignatureTool } from '../signature.js';

// ---------------------------------------------------------------------------
// The row a file's top-level calls are stored from (R-15) is a caller and
// nothing else: only the tools that list callers may show it.
// ---------------------------------------------------------------------------

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: [{ type: string; text: string }] }>;

interface CallersAnswer {
  readonly verified_callers: readonly { readonly file_path: string; readonly line: number; readonly caller_symbol: string; readonly context: string }[];
  readonly potential_matches: readonly { readonly file_path: string; readonly line: number; readonly reason: string }[];
}

const FILES = {
  'src/registry.ts': `export function register(name: string): void {}
export interface A { own(): void }
export interface B { own(): void }
export function make(): A { return { own() {} }; }
`,
  'src/use.ts': `import { register } from './registry.js';

register('first');

export function between(): number { return 1; }

register('second');
`,
};

describe('the row of a file\'s top-level code', () => {
  let dir: string;
  let db: Db;
  let call: (name: string, args: Record<string, unknown>) => Promise<string>;

  beforeAll(async () => {
    dir = makeProject('top-level-row');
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
    for (const register of [registerCallersTool, registerDependenciesTool, registerExportsTool, registerOutlineTool, registerProjectSkeletonTool, registerRenameImpactTool, registerSearchTool, registerSignatureTool]) register(server, ctx);
    call = async (name, args) => {
      const handler = handlers.get(name);
      if (handler === undefined) throw new Error(`tool ${name} is not registered`);
      return (await handler(args)).content[0].text;
    };
  });

  afterAll(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['mast_exports', { file_path: 'src/use.ts' }],
    ['mast_outline', { paths: ['src/use.ts'] }],
    ['mast_dependencies', { file_path: 'src/use.ts' }],
    ['mast_project_skeleton', {}],
    ['mast_search', { query: 'register top level' }],
    ['mast_signature', { symbol: 'between' }],
  ])('is not shown by %s', async (tool, args) => {
    const text = await call(tool, args);

    expect(text).toContain('use.ts');
    expect(text).not.toContain(FILE_TOP_LEVEL);
  });

  it.each(['mast_signature', 'mast_callers', 'mast_rename_impact'])('is not a symbol %s can be asked about', async (tool) => {
    expect(await call(tool, { symbol: FILE_TOP_LEVEL })).not.toContain('use.ts');
  });

  it.each(['mast_callers', 'mast_rename_impact'])('is a verified caller in %s, with the line of the call', async (tool) => {
    const answer = JSON.parse(await call(tool, { symbol: 'register' })) as CallersAnswer;

    expect(answer.verified_callers).toEqual([
      expect.objectContaining({ file_path: 'src/use.ts', line: 3, caller_symbol: FILE_TOP_LEVEL, context: `register('first');` }),
    ]);
  });

  it('leaves the verified call out of the sites to review, and keeps the file\'s other call there', async () => {
    const answer = JSON.parse(await call('mast_callers', { symbol: 'register' })) as CallersAnswer;
    const inFile = answer.potential_matches.filter((m) => m.file_path === 'src/use.ts').map((m) => m.line);

    expect(inFile).not.toContain(3);
    expect(inFile).toContain(7);
  });
});
