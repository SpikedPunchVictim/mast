import { rmSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../../graph/db.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import { configFor, indexFull, makeProject, writeFiles } from '../../../indexer/__tests__/graph-fixture.js';
import type { AppContext } from '../../context.js';
import { registerCallersTool } from '../callers.js';
import { registerRenameImpactTool } from '../rename-impact.js';

// ---------------------------------------------------------------------------
// D341. A constant that is not a function has no row in `symbols`. Asked for
// one, both tools answered as for a name that does not exist: nothing found,
// and no word that nothing had been looked for.
// ---------------------------------------------------------------------------

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: [{ type: string; text: string }] }>;

interface Answer {
  readonly verified_callers: readonly { readonly caller_symbol: string }[];
  readonly potential_matches: readonly { readonly file_path: string; readonly line: number }[];
  readonly no_entry_hint?: string;
  readonly calls_recorded_under?: readonly { readonly symbol: string }[];
  readonly summary: { readonly potential_count: number; readonly potential_truncated?: number; readonly checklist?: string };
}

const FILES = {
  'src/ext.ts': `export class Base { above(s: string): string { return s; } }
export class Ext extends Base { base(s: string): string { return s; } }
export const ext = new Ext();
export const base = ext.base.bind(ext);
export const above = ext.above.bind(ext);
`,
  'src/limit.ts': 'export const LIMIT = 5;\nexport const plain = (): number => 1;\n',
  'src/use.ts': `import { base, above } from './ext.js';
import { LIMIT, plain } from './limit.js';
export function useBase(): string { return base('a'); }
export function useAbove(): string { return above('a'); }
export function useLimit(): number { return LIMIT + plain(); }
`,
  // A second copy of the class and its bound constant.
  'src/copy.ts': `export class Copy { base(): void {} }
export const copy = new Copy();
export const base = copy.base.bind(copy);
`,
  // Declares a function of the same name as the bound constant.
  'src/a-other.ts': 'export function above(): void {}\n',
  'src/many.ts': `export const MANY = 1;\n${Array.from({ length: 60 }, (_, i) => `export function many${i}(): number { return MANY; }`).join('\n')}\n`,
};

describe.each(['mast_callers', 'mast_rename_impact'])('%s, asked for a name with no entry (D341)', (tool) => {
  let dir: string;
  let db: Db;
  let ask: (args: Record<string, unknown>) => Promise<Answer>;

  beforeEach(async () => {
    dir = makeProject('no-entry');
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

  it.each([{ symbol: 'LIMIT' }, { symbol: 'LIMIT', file_path: 'src/limit.ts' }])('lists where a constant is written, and says its callers are not known: $file_path', async (args) => {
    const answer = await ask(args);

    expect(answer.verified_callers).toEqual([]);
    expect(answer.potential_matches.map((m) => m.file_path)).toEqual(expect.arrayContaining(['src/limit.ts', 'src/use.ts']));
    expect(answer.summary.potential_count).toBe(answer.potential_matches.length);
    expect(answer.no_entry_hint).toContain('"LIMIT"');
    expect(answer).not.toHaveProperty('calls_recorded_under');
  });

  it('says how many places there are when the list was cut', async () => {
    const answer = await ask({ symbol: 'MANY' });

    expect(answer.potential_matches).toHaveLength(50);
    expect(answer.summary.potential_truncated).toBeGreaterThan(50);
  });

  it('names the method that the calls of a bound constant are recorded under', async () => {
    const answer = await ask({ symbol: 'base', file_path: 'src/ext.ts' });

    expect(answer.calls_recorded_under).toEqual([{ constant_file_path: 'src/ext.ts', symbol: 'Ext.base', file_path: 'src/ext.ts', verified_count: 1 }]);
    expect(answer.no_entry_hint).toContain('calls_recorded_under');
  });

  it('names the method behind each constant of the name when no file was given', async () => {
    const answer = await ask({ symbol: 'base' });

    expect(answer.calls_recorded_under?.map((c) => c.symbol)).toEqual(['Copy.base', 'Ext.base']);
  });

  it('names the class above that declares the method', async () => {
    const answer = await ask({ symbol: 'above', file_path: 'src/ext.ts' });

    expect(answer.calls_recorded_under).toEqual([{ constant_file_path: 'src/ext.ts', symbol: 'Base.above', file_path: 'src/ext.ts', verified_count: 1 }]);
  });

  it('names it beside the answer for a function of the same name when no file was given', async () => {
    const answer = await ask({ symbol: 'above' });

    expect(answer.calls_recorded_under).toHaveLength(1);
    expect(answer).not.toHaveProperty('no_entry_hint');
  });

  it('says nothing of it when the file of that function was given', async () => {
    expect(await ask({ symbol: 'above', file_path: 'src/a-other.ts' })).not.toHaveProperty('calls_recorded_under');
  });

  it('says that no indexed code has the name when none does', async () => {
    const answer = await ask({ symbol: 'nowhere' });

    expect(answer.potential_matches).toEqual([]);
    expect(answer.no_entry_hint).toContain('No indexed code');
  });

  it('does not blame the spelling when nothing is indexed at all', async () => {
    await db.deleteFrom('files').execute();
    await db.deleteFrom('chunks').execute();
    await db.deleteFrom('symbols').execute();

    const answer = await ask({ symbol: 'nowhere' });

    expect(answer).toHaveProperty('index_empty', true);
    expect(answer).not.toHaveProperty('no_entry_hint');
  });

  it('names the file that declares it when the file given does not', async () => {
    const answer = await ask({ symbol: 'plain', file_path: 'src/use.ts' });

    expect(answer.no_entry_hint).toContain('src/limit.ts');
    expect(answer.no_entry_hint).not.toContain('constant');
  });

  it('adds nothing for a name with an entry', async () => {
    const answer = await ask({ symbol: 'plain' });

    expect(answer).not.toHaveProperty('no_entry_hint');
    expect(answer).not.toHaveProperty('calls_recorded_under');
  });

  if (tool === 'mast_callers') {
    it('does not say the name is nowhere when it was asked not to look', async () => {
      const answer = await ask({ symbol: 'LIMIT', include_potential: false });

      expect(answer.potential_matches).toEqual([]);
      expect(answer.no_entry_hint).toContain('include_potential');
    });
  } else {
    it('does not say there is nothing to rename when the name is written somewhere', async () => {
      expect((await ask({ symbol: 'LIMIT' })).summary.checklist).not.toContain('nothing to rename');
      expect((await ask({ symbol: 'nowhere' })).summary.checklist).toContain('nothing to rename');
    });
  }
});
