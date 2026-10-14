// Pins the mechanisms that the `mast_search` description and the server
// instructions tell an agent to use to control Markdown doc chunks
// (doc-search-quality s01, release-0.5.0 M2). If any of these stop being true,
// the agent-facing text is wrong and must change with them.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resolveConfig } from '../../store/config.js';
import { runIndex } from '../../indexer/index.js';
import { openDatabase } from '../../graph/db.js';
import { SqliteChunkStore } from '../../store/sqliteChunkStore.js';
import { fusedSearch } from '../fused.js';

const config = { rrf_k: 60, declaration_exact_ranker: true };

let tmpDir: string;
let db: ReturnType<typeof openDatabase>;
let chunkStore: SqliteChunkStore;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), 'mast-docs-scope-'));
  // Six strong code hits for the bare word, one weak doc hit, one JS hit.
  for (let i = 0; i < 6; i++) {
    writeFileSync(join(tmpDir, `c${String(i)}.ts`), `// gizmo gizmo gizmo\nexport function run${String(i)}(): number {\n  return ${String(i)};\n}\n`);
  }
  writeFileSync(join(tmpDir, 'plain.js'), '// gizmo gizmo gizmo\nexport function runJs() {\n  return 1;\n}\n');
  writeFileSync(join(tmpDir, 'NOTES.md'), '# Notes\n\nThe gizmo appears once in a long paragraph about unrelated widgets, sprockets and cogs.\n');
  const resolved = resolveConfig({ projectRoot: tmpDir });
  await runIndex(resolved, { incremental: false });
  db = openDatabase(resolved.resolved_state_dir);
  chunkStore = new SqliteChunkStore(db);
});

afterAll(async () => {
  await db.destroy();
  rmSync(tmpDir, { recursive: true, force: true });
});

const paths = async (input: { language?: 'typescript' | 'javascript' | 'markdown'; chunk_type?: 'doc'; limit?: number }): Promise<string[]> => {
  const { results } = await fusedSearch(db, { query: 'gizmo', limit: 20, ...input }, config, chunkStore);
  return results.map((r) => r.file_path).sort();
};

describe('controlling doc chunks in mast_search', () => {
  it('unscoped, a bare word returns the doc alongside code', async () => {
    expect(await paths({})).toContain('NOTES.md');
  });

  it("language 'typescript' drops docs, and also drops .js files", async () => {
    const got = await paths({ language: 'typescript' });
    expect(got.filter((p) => p === 'NOTES.md' || p === 'plain.js')).toEqual([]);
  });

  it("language 'markdown' returns docs only", async () => {
    expect(await paths({ language: 'markdown' })).toEqual(['NOTES.md']);
  });

  it("chunk_type 'doc' is a post-filter: it can return fewer than limit where language 'markdown' does not", async () => {
    expect(await paths({ chunk_type: 'doc', limit: 1 })).toEqual([]);
    expect(await paths({ language: 'markdown', limit: 1 })).toEqual(['NOTES.md']);
  });
});
