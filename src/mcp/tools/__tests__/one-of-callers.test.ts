import { rmSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCheckerPass } from '../../../graph/checker-resolver.js';
import { openDatabase, type Db } from '../../../graph/db.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import { configFor, indexFull, makeProject, writeFiles } from '../../../indexer/__tests__/graph-fixture.js';
import type { AppContext } from '../../context.js';
import { registerCallersTool } from '../callers.js';
import { registerRenameImpactTool } from '../rename-impact.js';

// ---------------------------------------------------------------------------
// An edge marked as one of several declarations a call may run is not a
// verified caller: which declaration runs is not known. Both tools list the
// call among the sites to review, and say how many declarations there are.
// ---------------------------------------------------------------------------

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: [{ type: string; text: string }] }>;

interface Answer {
  readonly verified_callers: readonly { readonly caller_symbol: string }[];
  readonly potential_matches: readonly { readonly file_path: string; readonly line: number; readonly context: string; readonly reason: string; readonly one_of?: number }[];
}

const FILES = {
  'src/types.ts': `export interface Exec { own(): void }
export interface Load { own(): void }
export class First { run(): void { leaf(); } }
export class Second { run(): void {} }
export function leaf(): void {}
export function inTypes(c: Exec | Load): void {
  c.own();
}
`,
  'src/use.ts': `import type { Exec, First, Load, Second } from './types.js';
export function either(c: Exec | Load): void {
  c.own();
}
export function sure(e: Exec): void {
  e.own();
}
export function outer(c: Exec | Load): void {
  either(c);
}
export function pick(x: First | Second): void {
  x.run();
}
`,
};

describe('a call that runs one of several declarations, asked about through the tools', () => {
  let dir: string;
  let db: Db;
  let call: (name: string, args: Record<string, unknown>) => Promise<Answer>;

  beforeEach(async () => {
    dir = makeProject('one-of-callers');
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
    call = async (name, args) => {
      const handler = handlers.get(name);
      if (handler === undefined) throw new Error(`tool ${name} is not registered`);
      return JSON.parse((await handler(args)).content[0].text) as Answer;
    };
  });
  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['mast_callers', 'mast_rename_impact'])('%s lists it to review with how many, and the call that names one declaration as verified', async (tool) => {
    const answer = await call(tool, { symbol: 'Exec.own', file_path: 'src/types.ts' });

    expect(answer.verified_callers.map((c) => c.caller_symbol)).toEqual(['sure']);
    // The declarations in `types.ts` are listed too, as they were: the name is written there.
    expect(answer.potential_matches.filter((m) => m.file_path === 'src/use.ts')).toEqual([
      { file_path: 'src/use.ts', line: 2, context: 'either', reason: 'one_of_several_targets', one_of: 2 },
    ]);
    // The declarations are in the file of another such call, and are not taken for it.
    const inTypes = answer.potential_matches.filter((m) => m.file_path === 'src/types.ts');
    expect(inTypes.filter((m) => m.reason === 'one_of_several_targets').map((m) => m.context)).toEqual(['inTypes']);
    expect(inTypes.length).toBeGreaterThan(1);
  });

  // D197: the pass finds the call, cannot put its edge over the marked row, and
  // records that the site calls the symbol; the site was then in neither list.
  it.each(['mast_callers', 'mast_rename_impact'])('%s still lists it to review after the checker pass has judged the call', async (tool) => {
    writeFiles(dir, { 'tsconfig.json': '{ "compilerOptions": { "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true }, "include": ["src"] }' });
    await runCheckerPass(db, new SqliteChunkStore(db), configFor(dir));

    const answer = await call(tool, { symbol: 'Load.own', file_path: 'src/types.ts' });

    expect(answer.verified_callers).toEqual([]);
    expect(answer.potential_matches.filter((m) => m.reason === 'one_of_several_targets')).toEqual([
      { file_path: 'src/use.ts', line: 2, context: 'either', reason: 'one_of_several_targets', one_of: 2 },
      { file_path: 'src/types.ts', line: 6, context: 'inTypes', reason: 'one_of_several_targets', one_of: 2 },
    ]);
  });

  // D233: the one-of sites were attached only to chunks that identifier search
  // found for the name, and a parameter typed with an alias of the union never
  // writes the member's owner, so the call was in neither list.
  it.each(['mast_callers', 'mast_rename_impact'])('%s lists to review a call on a value typed with an alias of the union (D233)', async (tool) => {
    writeFiles(dir, {
      'src/alias.ts': `import type { Exec, Load } from './types.js';
type Either = Exec | Load;
export function viaAlias(c: Either): void {
  c.own();
}
`,
    });
    await indexFull(dir);

    const answer = await call(tool, { symbol: 'Exec.own', file_path: 'src/types.ts' });

    expect(answer.potential_matches.filter((m) => m.file_path === 'src/alias.ts')).toEqual([
      { file_path: 'src/alias.ts', line: 3, context: 'viaAlias', reason: 'one_of_several_targets', one_of: 2 },
    ]);
  });

  it('mast_callers does not walk through it to the callers of the caller', async () => {
    const answer = await call('mast_callers', { symbol: 'Load.own', file_path: 'src/types.ts', transitive: true, include_potential: false });

    expect(answer.verified_callers).toEqual([]);
  });

  it('mast_callers does not walk through it from a verified caller either', async () => {
    const answer = await call('mast_callers', { symbol: 'leaf', transitive: true, include_potential: false });

    expect(answer.verified_callers.map((c) => c.caller_symbol)).toEqual(['First.run']);
  });
});
