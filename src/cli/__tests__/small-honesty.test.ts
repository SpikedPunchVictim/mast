import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../graph/db.js';
import { runIndex } from '../../indexer/index.js';
import { resolveConfig } from '../../store/config.js';
import { LOCK_METRICS_FILENAME } from '../../store/lockMetrics.js';
import { recordToolCall } from '../../telemetry/metrics.js';
import { runCli } from '../program.js';
import { runQuery } from '../query.js';

// Commands that ended well over something that had gone wrong, or ended with a
// stack trace over something that was the user's to fix.

let root: string;
let state: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mast-honesty-'));
  state = join(root, '.mast');
  writeFileSync(join(root, 'a.ts'), 'export function target() { return 1; }\n');
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function cli(...args: string[]): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  let out = '';
  let err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { err += String(chunk); return true; });
  const code = await runCli(['node', 'mast', ...args], (text) => { err += text; });
  vi.restoreAllMocks();
  const exitCode = code ?? Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { code: exitCode, out, err };
}

async function index(): Promise<void> {
  await runIndex(resolveConfig({ projectRoot: root }), { incremental: false });
}

async function rawCalls(): Promise<number> {
  const db = openDatabase(state);
  try {
    return (await db.selectFrom('metrics').select('id').execute()).length;
  } finally {
    await db.destroy();
  }
}

describe('a damaged file in the state directory (D382)', () => {
  it('reads a cut-short file_manifest.json as no manifest, and writes it whole again', async () => {
    await index();
    const manifest = join(state, 'file_manifest.json');
    const whole = readFileSync(manifest, 'utf8');
    writeFileSync(manifest, whole.slice(0, whole.length / 2));

    expect((await cli('status', root)).code).toBe(0);
    expect((await cli('index', root, '--incremental')).code).toBe(0);

    expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual(JSON.parse(whole));
  });

  it.each([
    ['is not a database', 'x'.repeat(8192)],
    ['is cut short', null],
  ])('names graph.db when it %s, and rebuilds once it is deleted', async (_label, text) => {
    await index();
    const graph = join(state, 'graph.db');
    writeFileSync(graph, text ?? readFileSync(graph).subarray(0, 6000));

    const { code, err } = await cli('search', 'target', root);
    expect({ code, namesIt: err.includes(graph) }).toEqual({ code: 1, namesIt: true });

    for (const file of [graph, `${graph}-wal`, `${graph}-shm`]) rmSync(file, { force: true });
    expect((await cli('index', root)).code).toBe(0);
    expect((await cli('search', 'target', root)).out).toContain('a.ts');
  });
});

describe('mast query and mast search', () => {
  it('are counted in the metrics (D387)', async () => {
    await index();
    await runQuery('mast_search', '{"query":"target"}', { path: root });
    await runQuery('mast_search', '{"query":"target"}', { path: root });
    expect(await rawCalls()).toBe(2);
  });

  it('do not wait for a writer to count the call (D387)', async () => {
    await index();
    const writer = openDatabase(state);
    await writer.connection().execute(async (held) => {
      await sql`BEGIN IMMEDIATE`.execute(held);
      const start = Date.now();
      expect(await runQuery('mast_search', '{"query":"target"}', { path: root })).toContain('a.ts');
      expect(Date.now() - start).toBeLessThan(3000);
      await sql`ROLLBACK`.execute(held);
    });
    await writer.destroy();
  });
});

describe('mast metrics', () => {
  async function record(daysAgo: number, tokens: number): Promise<void> {
    const db = openDatabase(state);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - daysAgo * 86_400_000 });
    try {
      await recordToolCall(db, {
        toolName: 'mast_search', tokensReturned: tokens, tokensFullFileBound: 100, durationMs: 10, sessionId: 's', status: 'ok',
      });
    } finally {
      vi.useRealTimers();
      await db.destroy();
    }
  }

  it.each(['-3', 'abc', '', '1.5', '1e3'])('refuses --keep-days=%s and deletes nothing (D388)', async (value) => {
    await index();
    await record(0, 1);
    for (const action of ['--rollup', '--vacuum']) {
      const { code, err } = await cli('metrics', root, action, `--keep-days=${value}`);
      expect({ code, says: err.includes('--keep-days') }).toEqual({ code: 1, says: true });
    }
    expect(await rawCalls()).toBe(1);
  });

  it('still counts what was rolled up, once (D388)', async () => {
    await index();
    for (const [daysAgo, tokens] of [[20, 5], [20, 7], [1, 11]] as const) await record(daysAgo, tokens);
    const summary = async (): Promise<{ calls: number; tokens_returned_total: number; p50_duration_ms: number | null }> =>
      (JSON.parse((await cli('metrics', root, '--since', '30d', '--json')).out) as [never])[0];
    const before = await summary();
    expect(before).toMatchObject({ calls: 3, tokens_returned_total: 23 });

    await cli('metrics', root, '--rollup');

    expect(await rawCalls()).toBe(1);
    expect(await summary()).toEqual(before);
    expect(JSON.parse((await cli('metrics', root, '--since', '7d', '--json')).out)).toMatchObject([{ calls: 1 }]);
  });

  it('shows no duration for a tool whose calls are all rolled up (D388)', async () => {
    await index();
    await record(20, 5);
    await cli('metrics', root, '--rollup');
    const { out } = await cli('metrics', root, '--since', '30d', '--json');
    expect(JSON.parse(out)).toMatchObject([{ calls: 1, avg_duration_ms: 10, p50_duration_ms: null, p95_duration_ms: null }]);
    expect((await cli('metrics', root, '--since', '30d')).out).toMatch(/mast_search +1 +5 +10\.0 +- +- /);
  });

  it('says what --since takes, without a stack trace (D392)', async () => {
    await index();
    const { code, err } = await cli('metrics', root, '--since', '1w');
    expect(code).toBe(1);
    expect(err).toBe('mast: --since takes a number and a unit, as in 7d, 24h or 30m, not "1w"\n');
  });

  it('sums up a very long lock log (D392)', async () => {
    mkdirSync(state, { recursive: true });
    const line = JSON.stringify({ kind: 'released', type: 'structure', caller: 'c', holdMs: 3, timestamp: 1 });
    const { summarizeLockMetricsJsonl } = await import('../../telemetry/lockMetricsSummary.js');
    const one = summarizeLockMetricsJsonl(line);
    expect(one.malformed_line_count).toBe(0);
    writeFileSync(join(state, LOCK_METRICS_FILENAME), `${line}\n`.repeat(200_000));
    const { out } = await cli('metrics', root, '--locks', '--json');
    expect(JSON.parse(out)).toMatchObject({ callers: [{ count: 200_000, hold_max_ms: 3 }] });
  });
});

describe('exit codes', () => {
  it('mast init ends with 1 when a file could not be written to the index (D389)', async () => {
    mkdirSync(state, { recursive: true });
    const db = openDatabase(state);
    await sql`CREATE TRIGGER refuse BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT, 'made to fail'); END`.execute(db);
    await db.destroy();

    expect(await cli('init', root)).toMatchObject({ code: 1, out: expect.stringContaining('1 files not written') });
  });

  it('mast status ends with 1 without an index, as JSON too (D393)', async () => {
    expect((await cli('status', root)).code).toBe(1);
    const { code, out } = await cli('status', root, '--json');
    expect(code).toBe(1);
    expect(JSON.parse(out)).toMatchObject({ initialised: false });
  });

  it('mast setup refuses a folder that is not there, and does not make it (D391)', async () => {
    const missing = join(root, 'mistyped');
    const { code, err } = await cli('setup', 'claude', missing);
    expect({ code, says: err.includes('mistyped') }).toEqual({ code: 1, says: true });
    expect(existsSync(missing)).toBe(false);
  });
});

describe('one Markdown file that cannot be read (D390)', () => {
  it.skipIf(process.getuid?.() === 0)('is an entry in `errors`, beside the answer about the others', async () => {
    writeFileSync(join(root, 'good.md'), '# Good\n\ntext\n');
    writeFileSync(join(root, 'locked.md'), '# Locked\n');
    await index();
    chmodSync(join(root, 'locked.md'), 0o000);

    const outline = JSON.parse(await runQuery('mast_outline', '{"paths":["good.md","locked.md"]}', { path: root })) as { outline: string };
    expect(outline).toMatchObject({ errors: [{ path: 'locked.md', error: 'cannot be read (EACCES)' }] });
    expect(outline.outline).toContain('Good');
  });
});

describe('a reader that leaves early (D392)', () => {
  it('ends the command without a stack trace', () => {
    const repo = join(dirname(new URL(import.meta.url).pathname), '../../..');
    const entry = join(root, 'entry.mjs');
    writeFileSync(entry, [
      `import { ignoreClosedPipes } from ${JSON.stringify(join(repo, 'src/cli/closed-pipe.ts'))};`,
      'ignoreClosedPipes();',
      "for (let i = 0; i < 50; i++) { process.stdout.write('x'.repeat(65536) + '\\n'); await new Promise((r) => setTimeout(r, 2)); }",
      "process.stderr.write('reached the end');",
    ].join('\n'));
    const run = spawnSync('/bin/sh', ['-c', `"${process.execPath}" --experimental-strip-types "${entry}" | head -c 10 >/dev/null`], { encoding: 'utf8' });
    expect(run.stderr).toContain('reached the end');
    expect(run.stderr).not.toContain('EPIPE');
  });
});
