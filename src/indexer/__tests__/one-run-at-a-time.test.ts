import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../graph/db.js';
import { listPendingEdgeRepairs } from '../../graph/importer-repair.js';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { LockCompromisedError } from '../../store/lock.js';
import { runIndex } from '../index.js';
import { resolveWaitingFiles } from '../waiting-files.js';
import { editFile, expectGraphEqualsFullIndex, makeProject, writeFiles } from './graph-fixture.js';

// D348, D349. The `structure` lock is taken for one batch at a time, so two runs could work
// on one index in turn. One then linked a caller through a class whose own links the other
// had removed and not yet put back, found nothing, and took the caller off the waiting list.

const BASE = 'export class Base { run(): void {} }\n';
const MID = "import { Base } from './a-base.js';\nexport class Mid extends Base { a = 1; }\n";
// One more member that others can see, so that `z-use.ts` is linked again.
const MID_CHANGED = "import { Base } from './a-base.js';\nexport class Mid extends Base { a = 1; stop(): void {} }\n";
const USE = "import { Mid } from './a-mid.js';\nexport function go(m: Mid): void { m.run(); m.stop(); }\n";
/** Enough files for a run to have several batches of 16. */
const FILLERS = Array.from({ length: 40 }, (_, i) => `m-filler${String(i)}.ts`);
const TOTAL = FILLERS.length + 3;
const STILL_WAITING_MS = 300;

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

describe('one index run at a time', () => {
  let dir: string;
  let config: ResolvedConfig;

  beforeEach(() => {
    dir = makeProject('one-run');
    writeFiles(dir, { 'a-base.ts': BASE, 'a-mid.ts': MID, 'z-use.ts': USE, ...Object.fromEntries(FILLERS.map((name) => [name, 'export const a = 1;\n'])) });
    config = resolveConfig({ projectRoot: dir });
    mkdirSync(config.resolved_state_dir, { recursive: true });
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const editEverything = (): void => {
    editFile(dir, 'a-mid.ts', MID_CHANGED);
    for (const name of FILLERS) editFile(dir, name, 'export const a = 1;\nexport const b = 2;\n');
  };

  /** Starts a run, and `other` once the first is between two batches. The first then waits a moment for it. */
  const startDuring = async <T>(incremental: boolean, other: () => Promise<T>): Promise<{ readonly endedDuring: boolean; readonly result: T }> => {
    let started: Promise<T> | undefined;
    let ended = false;
    let endedDuring = false;
    let batches = 0;
    await runIndex(config, {
      incremental,
      betweenBatches: async () => {
        if (batches++ !== 1) return;
        started = other().finally(() => { ended = true; });
        await pause(STILL_WAITING_MS);
        endedDuring = ended;
      },
    });
    if (started === undefined) throw new Error('the first run had no second batch');
    return { endedDuring, result: await started };
  };

  it('makes a second run wait until the first has ended', async () => {
    await runIndex(config, { incremental: false });
    editEverything();

    const { endedDuring } = await startDuring(true, () => runIndex(config, { incremental: true }));

    expect(endedDuring).toBe(false);
    await expectGraphEqualsFullIndex(dir);
  });

  it('builds a first index once when two runs want it', async () => {
    const { result } = await startDuring(false, () => runIndex(config, { incremental: false }));

    expect(result.filesIndexed).toBe(0);
    await expectGraphEqualsFullIndex(dir);
  });

  it('still indexes every file when a full run over a finished index had to wait', async () => {
    await runIndex(config, { incremental: false });
    editEverything();

    const { result } = await startDuring(true, () => runIndex(config, { incremental: false }));

    expect(result.filesIndexed).toBe(TOTAL);
  });

  it('keeps every link when a question links the waiting files between two batches', async () => {
    await runIndex(config, { incremental: false });
    editEverything();
    const db = openDatabase(config.resolved_state_dir);
    const linkedMeanwhile = new Set<string>();
    try {
      let batches = 0;
      // As a server's own run does: what waits is left to questions.
      await runIndex(config, {
        incremental: true,
        edgeRepairBudgetMs: 0,
        betweenBatches: async () => {
          if (batches++ === 0) return;
          const before = await listPendingEdgeRepairs(db);
          await resolveWaitingFiles(db, config, { budgetMs: undefined });
          const after = new Set(await listPendingEdgeRepairs(db));
          for (const path of before) if (!after.has(path)) linkedMeanwhile.add(path);
        },
      });
      await resolveWaitingFiles(db, config, { budgetMs: undefined });
    } finally {
      await db.destroy();
    }

    expect([...linkedMeanwhile]).toContain('z-use.ts');
    await expectGraphEqualsFullIndex(dir);
  });

  it('takes over from a run that died', async () => {
    writeFileSync(join(config.resolved_state_dir, 'run'), '1');
    const left = join(config.resolved_state_dir, 'run.lock');
    mkdirSync(left);
    const longAgo = Date.now() / 1000 - 60;
    utimesSync(left, longAgo, longAgo);

    const result = await runIndex(config, { incremental: true });

    expect(result.filesIndexed).toBe(TOTAL);
  });

  it('stops writing once another process has taken its place', async () => {
    let batches = 0;
    const overtaken = runIndex(config, {
      incremental: false,
      betweenBatches: () => {
        // What a process that judged this one dead leaves behind.
        if (batches++ === 1) writeFileSync(join(config.resolved_state_dir, 'run'), '1');
        return Promise.resolve();
      },
    });

    await expect(overtaken).rejects.toThrow(LockCompromisedError);
    expect(batches).toBe(2);
  });
});
