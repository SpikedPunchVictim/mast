import { randomUUID } from 'node:crypto';
import { countPendingEdgeRepairs } from '../graph/importer-repair.js';
import { openDatabase, type Db } from '../graph/db.js';
import { measureFreshness } from '../indexer/freshness.js';
import { walkProject } from '../indexer/walker.js';
import { runIndex } from '../indexer/index.js';
import { resolveWaitingFiles } from '../indexer/waiting-files.js';
import type { ResolvedConfig } from '../store/config.js';
import { isAwaitingFirstRun, readIndexStamp } from '../store/index-stamp.js';
import { SqliteChunkStore } from '../store/sqliteChunkStore.js';
import { createCaptureServer } from './capture-server.js';
import { createFreshnessProbe, type FreshnessProbe } from './freshness-probe.js';
import { createQueryTimeSync, type QueryTimeSync } from './query-time-sync.js';
import { registerAllTools } from './register-tools.js';
import { createRepairDrain, DRAIN_SLICE_MS, type RepairDrain } from './repair-drain.js';
import type { ServedRoot } from './served-roots.js';
import { bootstrapState } from './startup.js';
import type { Turns } from './turns.js';

/** The longest a question waits for its index: the limit agreed for a worktree 50 commits back (ADR 024). */
export const QUERY_WAIT_MS = 10_000;

const warn = (message: string): void => { process.stderr.write(`${message}\n`); };

/** Finishes the files a run left waiting, on a connection of its own so that a question asked meanwhile is not queued behind a slice. */
export function createIndexDrain(config: ResolvedConfig, turns: Turns): RepairDrain {
  return createRepairDrain({
    turn: (run) => turns.spare(run),
    slice: async () => {
      const own = openDatabase(config.resolved_state_dir);
      try {
        if ((await countPendingEdgeRepairs(own)) > 0) await resolveWaitingFiles(own, config, { budgetMs: DRAIN_SLICE_MS });
        return await countPendingEdgeRepairs(own);
      } finally {
        await own.destroy();
      }
    },
    onWarn: warn,
  });
}

/**
 * Freshness at query time for one index (ADR 024, T-9): walk and compare, and
 * index only when something differs. Importers are left to the tools, which
 * resolve the ones a question names, and to `drain`.
 */
export function createIndexSync(
  config: ResolvedConfig,
  db: Db,
  freshness: FreshnessProbe,
  drain: RepairDrain,
  turns: Turns,
  /** Indexing already under way, which a round waits for rather than doing it twice. */
  underWay: () => Promise<void> = () => Promise.resolve(),
): QueryTimeSync {
  return createQueryTimeSync({
    round: async (filesWritten, wanted) => {
      await underWay();
      const stamp = readIndexStamp(config.resolved_state_dir);
      const comparable = stamp.kind === 'current' && !isAwaitingFirstRun(stamp.meta);
      const walked = comparable ? await walkProject(config) : undefined;
      if (walked !== undefined && (await measureFreshness(config, db, walked)).total === 0) return;
      try {
        const run = {
          incremental: true,
          edgeRepairBudgetMs: 0,
          // Before a search is let go: the count was taken before these files were
          // written, and would report them missing (D334).
          onFilesWritten: () => { freshness.invalidate(); filesWritten(); },
        };
        // Preparing gives way to questions, until one asks about this very checkout:
        // pausing for that one would keep it waiting for itself.
        await (wanted === null
          // At once, so the walk just made still holds. Preparing may pause first.
          ? turns.awaited(() => runIndex(config, { ...run, ...(walked !== undefined ? { walked } : {}) }))
          : runIndex(config, { ...run, betweenBatches: () => Promise.race([turns.quiet(), wanted]) }));
      } finally {
        freshness.invalidate();
        freshness.refresh();
      }
      drain.start();
    },
    waitMs: QUERY_WAIT_MS,
    onWarn: warn,
  });
}

/** Opens the index of a checkout the server was not started in. */
export async function openServedRoot(config: ResolvedConfig, turns: Turns): Promise<ServedRoot> {
  await bootstrapState(config);
  const db = openDatabase(config.resolved_state_dir);
  const freshness = createFreshnessProbe(config, db);
  const drain = createIndexDrain(config, turns);
  const sync = createIndexSync(config, db, freshness, drain, turns);
  const { server, tools } = createCaptureServer();
  registerAllTools(server, { db, chunkStore: new SqliteChunkStore(db), config, sessionId: randomUUID(), freshness, refreshesOnQuery: true });
  return {
    tools,
    // Awaited from here too: a question may wait for a round that preparing began.
    beforeQuery: (reads) => turns.awaited(() => sync.beforeQuery(reads)),
    prepare: async () => {
      // Nothing could be copied: indexing every file is for a question to ask for.
      if (readIndexStamp(config.resolved_state_dir).kind !== 'current') return;
      await sync.prepare();
      await drain.settled();
    },
    close: async () => {
      await sync.stop();
      await drain.stop();
      await db.destroy();
    },
  };
}
