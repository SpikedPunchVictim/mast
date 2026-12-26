import { mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  CallersResponse, DependenciesResponse, ExportsResponse, ProjectSkeletonResponse, SearchResponse, SignatureResponse,
} from '../../../ast/types.js';
import { openDatabase, type Db } from '../../../graph/db.js';
import { configFor, indexFull, makeProject, writeFiles } from '../../../indexer/__tests__/graph-fixture.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import type { AppContext } from '../../context.js';
import { registerCallersTool } from '../callers.js';
import { registerDependenciesTool } from '../dependencies.js';
import { registerExportsTool } from '../exports.js';
import { registerProjectSkeletonTool } from '../project-skeleton.js';
import { registerRenameImpactTool } from '../rename-impact.js';
import { registerSearchTool } from '../search.js';
import { registerSignatureTool } from '../signature.js';

// D363 to D367, D383: a question whose words, path or filter mast did not
// take as they were meant, and that got an empty answer without a word.

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: [{ type: string; text: string }] }>;

const invoiceSteps = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [
  `src/steps/f${String(i)}.ts`, `export function invoiceStep${String(i)}(invoice: string) { return invoice + invoice; }\n`,
]));

const FILES: Readonly<Record<string, string>> = {
  ...invoiceSteps,
  'src/ledger.ts': 'export interface LedgerRow { a: string; b: string; c: string; d: string; /** From an invoice. */ e: string }\n',
  'src/a.ts': "import { z } from './z';\nexport function alpha(x: number): number { return z(x); }\n",
  'src/z.ts': 'export function z(x: number) { return x; }\n',
  'src/auth/c.ts': 'export function authC() {}\n',
  'src/auth/deep/d.ts': 'export function authD() {}\n',
  'src/authz/b.ts': 'export function authzB() {}\n',
  'src/ui/App.tsx': 'export function App() { return null; }\n',
  'src/ui/[id]/page.tsx': 'export function Page() { return null; }\n',
  'src/color.ts': 'export enum Color { Red, Blue }\n/** Most at once. */\nexport const LIMIT = 5;\nconst inner = { port: 1 };\n',
  'src/both.ts': 'export interface Shape { r: number }\nexport const Shape = { red: 1 };\n',
  'src/words/size.ts': 'export function größeBerechnen() {}\n',
  'src/words/bill.ts': 'export function 請求書() {}\n',
  'src/words/bills.ts': 'export function 請求書を印刷() { return 請求書() + 請求書(); }\n',
  'src/words/task.ts': 'export function Übung() {}\n',
  'src/words/uses.ts': 'export function uses() { return id(id(id())); }\n',
  'src/words/id.ts': 'export function id() {}\n',
};

let root: string;
let db: Db;
const handlers = new Map<string, ToolHandler>();
const ask = async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
  const handler = handlers.get(tool);
  if (handler === undefined) throw new Error(`${tool} is not registered`);
  return JSON.parse((await handler(args)).content[0].text) as T;
};
const search = (args: Record<string, unknown>): Promise<SearchResponse> => ask('mast_search', args);
const skeleton = (args: Record<string, unknown>): Promise<ProjectSkeletonResponse> => ask('mast_project_skeleton', args);
const namesFound = async (args: Record<string, unknown>): Promise<readonly (string | null)[]> =>
  (await search(args)).results.map((r) => r.symbol_name);
const filesListed = async (args: Record<string, unknown>): Promise<readonly string[]> =>
  (await skeleton(args)).files.map((f) => f.file_path);

beforeAll(async () => {
  root = makeProject('mast-asked-');
  writeFiles(root, FILES);
  await indexFull(root);
  mkdirSync(`${root}-links`);
  symlinkSync(root, join(`${root}-links`, 'project'));
  const config = configFor(root);
  db = openDatabase(config.resolved_state_dir);
  const server = { tool: (name: string, _d: string, _s: object, handler: ToolHandler) => { handlers.set(name, handler); } };
  const ctx: AppContext = { config, db, chunkStore: new SqliteChunkStore(db), sessionId: 'test' };
  for (const register of [
    registerCallersTool, registerDependenciesTool, registerExportsTool, registerProjectSkeletonTool,
    registerRenameImpactTool, registerSearchTool, registerSignatureTool,
  ]) register(server as unknown as McpServer, ctx);
});
afterAll(async () => {
  await db.destroy();
  rmSync(root, { recursive: true, force: true });
  rmSync(`${root}-links`, { recursive: true, force: true });
});

describe('a search limited to a kind of declaration (D363)', () => {
  it('finds the one interface behind many better matches of another kind', async () => {
    expect(await namesFound({ query: 'invoice', chunk_type: 'interface', limit: 3 })).toEqual(['LedgerRow']);
  });

  it('finds no unexported declaration when only exported ones are asked for', async () => {
    expect(await namesFound({ query: 'inner', only_exported: true })).not.toContain('inner');
  });
});

describe('a search by words that are not long English ones (D364)', () => {
  it.each([['größeBerechnen'], ['größe'], ['請求書'], ['Übung']])('finds the declaration of %s', async (query) => {
    const wanted = query === 'größe' ? 'größeBerechnen' : query;
    expect((await namesFound({ query }))[0]).toBe(wanted);
  });

  it('finds a name of two letters, its declaration first', async () => {
    expect(await namesFound({ query: 'id' })).toEqual(['id', 'uses']);
  });

  it('keeps to the filters for a name of two letters', async () => {
    expect(await namesFound({ query: 'id', file_pattern: 'src/ui/**' })).toEqual([]);
  });

  it.each([['***'], ['']])('says that "%s" has no word to search for', async (query) => {
    expect((await search({ query })).empty_because).toMatch(/no word/);
  });
});

describe('a file asked for by another spelling of its path (D365)', () => {
  const spellings = ['./src/a.ts', 'src//a.ts', 'src/ui/../a.ts', 'src\\a.ts', '<root>/src/a.ts', '<link>/src/a.ts'];
  const spelled = (path: string): string => path.replace('<root>', root).replace('<link>', join(`${root}-links`, 'project'));

  it.each(spellings)('is found by every tool that takes a path: %s', async (path) => {
    const file_path = spelled(path);
    const exports = await ask<ExportsResponse>('mast_exports', { file_path });
    const dependencies = await ask<DependenciesResponse>('mast_dependencies', { file_path });
    const signature = await ask<SignatureResponse>('mast_signature', { symbol: 'alpha', file_path });

    expect([exports.file_path, exports.exports.map((e) => e.name)]).toEqual(['src/a.ts', ['alpha']]);
    expect(dependencies.imports.map((i) => i.module)).toEqual(['./z']);
    expect(signature.results.map((r) => r.symbol)).toEqual(['alpha']);
  });

  it('has its callers', async () => {
    const answer = await ask<CallersResponse>('mast_callers', { symbol: 'z', file_path: './src/z.ts' });
    expect(answer.verified_callers.map((c) => c.file_path)).toEqual(['src/a.ts']);
  });

  it.each([
    ['mast_exports', {}], ['mast_dependencies', {}], ['mast_signature', { symbol: 'alpha' }],
    ['mast_callers', { symbol: 'alpha' }], ['mast_rename_impact', { symbol: 'alpha' }],
  ])('is said not to exist when it does not: %s', async (tool, args) => {
    const answer = await ask<{ readonly empty_because?: string }>(tool, { ...args, file_path: 'src/nope.ts' });
    expect(answer.empty_because).toMatch(/no such file: src\/nope\.ts/);
  });

  it('is named when only the case differs', async () => {
    const answer = await ask<ExportsResponse>('mast_exports', { file_path: 'src/A.ts' });
    expect(answer.empty_because).toContain('src/a.ts');
  });

  it('says nothing about the path of a file that has no imports', async () => {
    const answer = await ask<DependenciesResponse>('mast_dependencies', { file_path: 'src/z.ts' });
    expect(answer).not.toHaveProperty('empty_because');
  });
});

describe('a file pattern (D366)', () => {
  it.each([['src/**/*.{ts,tsx}'], ['./src/ui/**'], ['src/ui/'], ['<root>/src/ui/**'], ['src/ui/{App,Other}.tsx']])(
    'selects the files it names: %s', async (pattern) => {
      const file_pattern = pattern.replace('<root>', root);
      expect(await namesFound({ query: 'App', file_pattern })).toContain('App');
      expect(await filesListed({ file_pattern })).toContain('src/ui/App.tsx');
    });

  it('still takes brackets as they are, for a route folder', async () => {
    expect(await filesListed({ file_pattern: 'src/ui/[id]/*.{ts,tsx}' })).toEqual(['src/ui/[id]/page.tsx']);
  });

  it('that matches no file is named in the answer', async () => {
    expect((await search({ query: 'App', file_pattern: 'lib/**' })).empty_because).toMatch(/lib\/\*\* matches no indexed file/);
    expect((await skeleton({ file_pattern: 'lib/**' })).empty_because).toMatch(/lib\/\*\* matches no indexed file/);
  });
});

describe('a constant and an enum (D367)', () => {
  it.each([['Color', 'export enum Color { Red, Blue }'], ['LIMIT', 'export const LIMIT = 5']])('%s has a signature', async (symbol, text) => {
    const { results } = await ask<SignatureResponse>('mast_signature', { symbol });
    expect(results.map((r) => [r.file_path, r.signature.includes(text)])).toEqual([['src/color.ts', true]]);
  });

  it('stands beside a type of its name', async () => {
    const { results } = await ask<SignatureResponse>('mast_signature', { symbol: 'Shape' });
    expect(results.map((r) => r.line)).toEqual([1, 2]);
  });

  it('is in the skeleton, once for each name', async () => {
    const { files } = await skeleton({ file_pattern: 'src/{color,both}.ts' });
    expect(files.map((f) => f.exports)).toEqual([['Shape'], ['Color', 'LIMIT']]);
  });
});

describe('a folder of the skeleton (D383)', () => {
  it.each([['src/auth'], ['./src/auth'], ['src/auth/'], ['<root>/src/auth']])('is a folder and not the start of a name: %s', async (directory) => {
    expect(await filesListed({ directory: directory.replace('<root>', root) })).toEqual(['src/auth/c.ts', 'src/auth/deep/d.ts']);
  });

  it('is the project when none is given, for max_depth too', async () => {
    expect(await filesListed({ max_depth: 1 })).toEqual([]);
    expect(await filesListed({ directory: '.', max_depth: 2 })).toEqual(await filesListed({ file_pattern: 'src/*' }));
  });

  it('that holds no indexed file is named in the answer', async () => {
    expect((await skeleton({ directory: 'src/nope' })).empty_because).toMatch(/src\/nope/);
  });
});
