import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../../graph/db.js';
import { runIndex } from '../../../indexer/index.js';
import { configFor, indexFull, makeProject, writeFiles } from '../../../indexer/__tests__/graph-fixture.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import type { AppContext } from '../../context.js';
import { registerCallersTool } from '../callers.js';
import { registerDependenciesTool } from '../dependencies.js';
import { registerSignatureTool } from '../signature.js';

// ---------------------------------------------------------------------------
// D352, D353 — straight after an edit, an answer drawn from links that are not
// up to date yet is put right first or says that it may be wrong.
// ---------------------------------------------------------------------------

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: [{ type: string; text: string }] }>;

const BASE = 'export class Base { run() {} }\n';
const MID = `import { Base } from './base.js';\nexport class Mid extends Base {}\n`;
const USES_MID = `import { Mid } from './mid.js';\nexport function go(m: Mid) { m.run(); }\n`;
const TOOL = (type: string): string => `export class Tool {\n  execute(x: ${type}) { return x; }\n}\nexport const tool: Tool = new Tool();\nexport const run = tool.execute.bind(tool);\n`;

interface CarrierCase {
  readonly name: string;
  readonly symbol: string;
  readonly files: Record<string, string>;
  readonly edit: Record<string, string>;
}

/** In each, a waiting file that never says the symbol's own name decides who calls it (D352). */
const CARRIED: readonly CarrierCase[] = [
  { name: 'a base class made after its subclass', symbol: 'Base.run', files: { 'mid.ts': MID, 'use.ts': USES_MID }, edit: { 'base.ts': BASE } },
  { name: 'a base class moved and exported again by name', symbol: 'Base.run', files: { 'base.ts': BASE, 'mid.ts': MID, 'use.ts': USES_MID }, edit: { 'base.ts': `export { Base } from './base2.js';\n`, 'base2.ts': BASE } },
  { name: 'a base class moved and exported again with a star', symbol: 'Base.run', files: { 'base.ts': BASE, 'mid.ts': MID, 'use.ts': USES_MID }, edit: { 'base.ts': `export * from './base2.js';\n`, 'base2.ts': BASE } },
  {
    name: 'a method returning a class made later', symbol: 'Ctx.send',
    files: { 'mid.ts': `import { Ctx } from './ctx.js';\nexport class App { make(): Ctx { return null as never; } }\n`, 'use.ts': `import { App } from './mid.js';\nexport function go(a: App) { a.make().send(); }\n` },
    edit: { 'ctx.ts': 'export class Ctx { send(x?: number) { return x; } }\n' },
  },
  {
    name: 'a constant holding an instance of a class made later', symbol: 'Ctx.send',
    files: { 'mid.ts': `import { Ctx } from './ctx.js';\nexport const inst: Ctx = new Ctx();\n`, 'use.ts': `import { inst } from './mid.js';\nexport function go() { inst.send(); }\n` },
    edit: { 'ctx.ts': 'export class Ctx { send() {} }\n' },
  },
  { name: 'a default export of a file made after its import', symbol: 'foo', files: { 'use.ts': `import q from './b.js';\nexport function go() { q(); }\n` }, edit: { 'b.ts': 'function foo() { return 1; }\nexport default foo;\n' } },
  { name: 'a constant the method is bound to', symbol: 'Tool.execute', files: { 'tool.ts': TOOL('number'), 'use.ts': `import { run } from './tool.js';\nexport function go() { return run(1); }\n` }, edit: { 'tool.ts': TOOL('string') } },
];

describe('a question about a file that waits to be linked again', () => {
  let dir: string;
  let db: Db;
  let budgetMs: number;
  let call: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

  beforeEach(() => {
    dir = makeProject('waiting-file');
    budgetMs = 60_000;
  });
  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Indexes `files`, makes the edit, and leaves every file that needs linking again waiting. */
  async function editWithoutLinking(files: Record<string, string>, edit: () => void): Promise<void> {
    writeFiles(dir, files);
    await indexFull(dir);
    edit();
    await runIndex(configFor(dir), { incremental: true, edgeRepairBudgetMs: 0 });
    const config = configFor(dir);
    db = openDatabase(config.resolved_state_dir);
    const ctx: AppContext = { db, chunkStore: new SqliteChunkStore(db), config, sessionId: 'test-session', get waitingFilesBudgetMs() { return budgetMs; } };
    const handlers = new Map<string, ToolHandler>();
    // mast-assertion-rule-allow: a four-line stand-in for the SDK server that
    // records handlers, the same seam tools.test.ts uses.
    const server = {
      tool(name: string, _description: string, _schema: unknown, handler: ToolHandler) {
        handlers.set(name, handler);
      },
    } as unknown as McpServer;
    registerCallersTool(server, ctx);
    registerDependenciesTool(server, ctx);
    registerSignatureTool(server, ctx);
    call = async (name, args) => {
      const handler = handlers.get(name);
      if (handler === undefined) throw new Error(`tool ${name} is not registered`);
      return JSON.parse((await handler(args)).content[0].text) as Record<string, unknown>;
    };
  }

  const USES_B = { 'use.ts': `import { b } from './b.js';\nexport const x = b;\n`, 'b.ts': 'export const b = 1;\n' };
  const removeB = (): void => { rmSync(join(dir, 'b.ts')); };
  const TAKES_OPT = { 'use.ts': `import type { Opt } from './types.js';\nexport function go(o: Opt): void {}\n` };
  const addOpt = (): void => { writeFiles(dir, { 'types.ts': 'export interface Opt { a: number }\n' }); };

  it('mast_dependencies no longer gives the path of a file that was deleted', async () => {
    await editWithoutLinking(USES_B, removeB);

    const response = await call('mast_dependencies', { file_path: 'use.ts' });

    expect(JSON.stringify(response['imports'])).not.toContain('"b.ts"');
  });

  it('mast_dependencies says that it may be incomplete when there is no time to link the file', async () => {
    await editWithoutLinking(USES_B, removeB);
    budgetMs = 0;

    const response = await call('mast_dependencies', { file_path: 'use.ts' });

    expect(response['pending_edge_repairs_hint']).toContain('may be incomplete');
  });

  it('mast_dependencies gives no warning when only other files wait', async () => {
    await editWithoutLinking({ ...USES_B, 'alone.ts': `import './use.js';\n` }, removeB);
    budgetMs = 0;

    const response = await call('mast_dependencies', { file_path: 'alone.ts' });

    expect(Object.keys(response)).not.toContain('pending_edge_repairs');
  });

  it.each([{ file_path: 'use.ts' }, {}])('mast_signature %o finds a parameter type whose file was just added', async (narrowed) => {
    await editWithoutLinking(TAKES_OPT, addOpt);

    const response = await call('mast_signature', { symbol: 'go', ...narrowed });

    expect(response['results']).toEqual([expect.objectContaining({ type_context: [expect.objectContaining({ name: 'Opt', file_path: 'types.ts' })] })]);
  });

  it('mast_signature says that it may be incomplete when there is no time to link the file', async () => {
    await editWithoutLinking(TAKES_OPT, addOpt);
    budgetMs = 0;

    const response = await call('mast_signature', { symbol: 'go' });

    expect(response['pending_edge_repairs_hint']).toContain('may be incomplete');
  });

  it('mast_callers does not call an answer settled while a file waits that decides it without naming the symbol', async () => {
    // mid.ts starts to inherit `run`, which use.ts calls through it; mid.ts never says "run".
    await editWithoutLinking(
      {
        'base.ts': 'export class Base { run(): void {} }\n',
        'mid.ts': `import { Base } from './late.js';\nexport class Mid extends Base { a = 1; }\n`,
        'use.ts': `import { Mid } from './mid.js';\nexport function go(m: Mid): void { m.run(); }\n`,
      },
      () => { writeFiles(dir, { 'late.ts': `export { Base } from './base.js';\n` }); },
    );

    const response = await call('mast_callers', { symbol: 'Base.run', include_potential: false });

    const found = JSON.stringify(response['verified_callers']).includes('use.ts');
    expect(found || String(response['pending_edge_repairs_hint']).includes('may still change this answer')).toBe(true);
  });

  it.each(CARRIED)('mast_callers finds the caller straight away through $name', async ({ symbol, files, edit }) => {
    await editWithoutLinking(files, () => { writeFiles(dir, edit); });

    const response = await call('mast_callers', { symbol });

    expect(response['verified_callers']).toEqual([expect.objectContaining({ file_path: 'use.ts', caller_symbol: 'go' })]);
  });
});
