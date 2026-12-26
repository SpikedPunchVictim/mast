import { rmSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExportsResponse, SignatureResponse, StatusResult } from '../../../ast/types.js';
import { openDatabase, type Db } from '../../../graph/db.js';
import { configFor, indexFull, makeProject, writeFiles } from '../../../indexer/__tests__/graph-fixture.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import type { AppContext } from '../../context.js';
import { registerExportsTool } from '../exports.js';
import { registerSignatureTool } from '../signature.js';
import { registerStatusTool } from '../status.js';

// D361, D379, D381: what a file exports without a declaration of its own, and
// what is missing because the file could only be read in part.

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: [{ type: string; text: string }] }>;

const FILES = {
  'barrel.ts': "export { a as z } from './many';\nexport * from './ns';\nimport { b } from './many';\nexport { b };\n",
  'many.ts': 'export const a = 1, b = 2;\n',
  'ns.ts': '/** Doc. */\nexport class N {}\nexport namespace N { export const z = 1 }\nexport namespace M { export const z = 1 }\n',
  'app.ts': "import app from './many';\nexport default app;\n",
  'both.ts': '/** The type. */\nexport interface Colour { r: number }\nexport const Colour = { red: 1 };\n',
  'over.ts': 'export function f(): void;\nexport function f(a: string): void;\nexport function f(a?: string): void {}\n',
  'half.ts': 'export function one() {}\nexport function two() {\n  if (x) {\n    call(\n}\nexport function three() {}\n',
};

let root: string;
let db: Db;
const handlers = new Map<string, ToolHandler>();
const ask = async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
  const handler = handlers.get(tool);
  if (handler === undefined) throw new Error(`${tool} is not registered`);
  return JSON.parse((await handler(args)).content[0].text) as T;
};
const exportsOf = (file: string): Promise<ExportsResponse> => ask('mast_exports', { file_path: file });

beforeAll(async () => {
  root = makeProject('mast-file-exports-');
  writeFiles(root, FILES);
  await indexFull(root);
  const config = configFor(root);
  db = openDatabase(config.resolved_state_dir);
  const server = { tool: (name: string, _d: string, _s: object, handler: ToolHandler) => { handlers.set(name, handler); } };
  const ctx: AppContext = { config, db, chunkStore: new SqliteChunkStore(db), sessionId: 'test' };
  for (const register of [registerExportsTool, registerSignatureTool, registerStatusTool]) register(server as unknown as McpServer, ctx);
});
afterAll(async () => {
  await db.destroy();
  rmSync(root, { recursive: true, force: true });
});

describe('mast_exports', () => {
  it('lists what a file re-exports by name, and the modules it re-exports whole', async () => {
    const answer = await exportsOf('barrel.ts');

    expect(answer.exports.map((e) => [e.name, e.from])).toEqual([['z', './many'], ['b', './many']]);
    expect(answer.exports_all_of).toEqual(['./ns']);
  });

  it('lists every name of one statement', async () => {
    expect((await exportsOf('many.ts')).exports.map((e) => e.name)).toEqual(['a', 'b']);
  });

  it('gives a namespace its name, beside a class of the same one', async () => {
    const answer = await exportsOf('ns.ts');

    expect(answer.exports.map((e) => [e.name, e.kind])).toEqual([['N', 'class'], ['N', 'namespace'], ['M', 'namespace']]);
  });

  it('lists each signature of an overloaded function under its name', async () => {
    const answer = await exportsOf('over.ts');

    expect(answer.exports.map((e) => [e.name, e.signature])).toEqual([
      ['f', 'function f(): void'], ['f', 'function f(a: string): void'], ['f', 'function f(a?: string): void'],
    ]);
  });

  it('lists a default export that is an imported name', async () => {
    expect((await exportsOf('app.ts')).exports).toMatchObject([{ name: 'default', from: './many', signature: 'export default app' }]);
  });

  it('tells the value from the type when both have one name (D379)', async () => {
    const [type, value] = (await exportsOf('both.ts')).exports;

    expect(type?.signature).toBe('interface Colour');
    expect(value?.signature).toContain('red: 1');
  });

  it('says so when part of the file could not be read, and only then (D381)', async () => {
    expect((await exportsOf('half.ts')).partly_read).toBe(true);
    expect(await exportsOf('many.ts')).not.toHaveProperty('partly_read');
  });
});

describe('a file that could only be read in part (D381)', () => {
  const HALF = { count: 1, paths: ['half.ts'] };

  it('is named when a symbol is not found, and not when it is', async () => {
    expect((await ask<SignatureResponse>('mast_signature', { symbol: 'three' })).partly_read_files).toEqual(HALF);
    expect(await ask<SignatureResponse>('mast_signature', { symbol: 'one' })).not.toHaveProperty('partly_read_files');
  });

  it('is counted by mast_status', async () => {
    expect((await ask<StatusResult>('mast_status', {})).partly_read_files).toEqual(HALF);
  });
});
