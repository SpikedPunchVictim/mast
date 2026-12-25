import { randomUUID } from 'node:crypto';
import { countPendingEdgeRepairs, listUnannouncedFiles } from '../graph/importer-repair.js';
import { openDatabase, type Db } from '../graph/db.js';
import { measureFreshness } from '../indexer/freshness.js';
import { walkWithSettings } from '../indexer/walker.js';
import { readImportSettings, sameImportSettings, storedImportSettings } from '../indexer/import-settings.js';
import { runIndex, type UnfinishedLinking } from '../indexer/index.js';
import { createKeptRecords, type KeptRecords } from '../indexer/kept-records.js';
import { resolveWaitingFiles } from '../indexer/waiting-files.js';
import type { ResolvedConfig } from '../store/config.js';
import { isAwaitingFirstRun, readIndexStamp } from '../store/index-stamp.js';
import { watchIndexFile } from '../store/index-file.js';
import { SqliteChunkStore } from '../store/sqliteChunkStore.js';
import { warmIndex } from '../store/warm-index.js';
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

/** Source bytes of the files whose records an index keeps in memory between edits. */
const KEPT_RECORDS_BYTES = 4_000_000;

/** The parsed files one index keeps. Its rounds, its drain and its tools share it. */
export const createIndexRecords = (): KeptRecords => createKeptRecords(KEPT_RECORDS_BYTES);

const warn = (message: string): void => { process.stderr.write(`${message}\n`); };

/** Finishes the files a run left waiting, on a connection of its own so that a question asked meanwhile is not queued behind a slice. */
export function createIndexDrain(config: ResolvedConfig, turns: Turns, keptRecords: KeptRecords = createIndexRecords()): RepairDrain {
  return createRepairDrain({
    turn: (run) => turns.spare(run),
    slice: async (giveWay) => {
      const own = openDatabase(config.resolved_state_dir);
      try {
        if ((await countPendingEdgeRepairs(own)) > 0) await resolveWaitingFiles(own, config, { budgetMs: DRAIN_SLICE_MS, giveWay, keptRecords });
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
  keptRecords: KeptRecords = createIndexRecords(),
): QueryTimeSync {
  let unfinished: UnfinishedLinking | undefined;
  // True until a round has ended with every written file linked. No file differs
  // after a round that gave way or failed, nor after a server that stopped in one,
  // and yet there is work for `runIndex`: `drain` leaves those files to it.
  let mayBeUnlinked = true;
  return createQueryTimeSync({
    round: async (filesWritten, wanted, giveWay) => {
      await underWay();
      const stamp = readIndexStamp(config.resolved_state_dir);
      const comparable = stamp.kind === 'current' && !isAwaitingFirstRun(stamp.meta);
      const walked = comparable ? await walkWithSettings(config) : undefined;
      if (mayBeUnlinked && comparable) mayBeUnlinked = (await listUnannouncedFiles(db)).length > 0;
      const importsMoved = walked !== undefined && !sameImportSettings(storedImportSettings(config.resolved_state_dir), readImportSettings(config.resolved_project_root, walked.settingsFiles));
      if (!importsMoved && !mayBeUnlinked && walked !== undefined && (await measureFreshness(config, db, walked.files)).total === 0) return;
      const resume = unfinished;
      unfinished = undefined;
      mayBeUnlinked = true;
      try {
        const run = {
          incremental: true,
          edgeRepairBudgetMs: 0,
          giveWay,
          keptRecords,
          ...(resume === undefined ? {} : { resume }),
          // Before a search is let go: the count was taken before these files were
          // written, and would report them missing (D334).
          onFilesWritten: () => { freshness.invalidate(); filesWritten(); },
        };
        // Preparing gives way to questions, until one asks about this very checkout:
        // pausing for that one would keep it waiting for itself.
        ({ unfinished } = await (wanted === null
          // At once, so the walk just made still holds. Preparing may pause first.
          ? turns.awaited(() => runIndex(config, { ...run, ...(walked !== undefined ? { walked } : {}) }))
          : runIndex(config, { ...run, betweenBatches: () => Promise.race([turns.quiet(), wanted]) })));
        mayBeUnlinked = unfinished !== undefined;
      } finally {
        freshness.invalidate();
        freshness.refresh();
      }
      // The next round is waiting to finish this, and has to come before `drain`.
      if (unfinished === undefined) drain.start();
    },
    waitMs: QUERY_WAIT_MS,
    onWarn: warn,
    onFirstQuestion: () => { void warmIndex(config.resolved_state_dir); },
  });
}

/**
 * Opens the index of a checkout the server was not started in, or the one it was, once
 * the file it had open is gone.
 *
 * @param options `servesAsIs`: nothing is indexed, as `mast serve` was asked to.
 */
export async function openServedRoot(config: ResolvedConfig, turns: Turns, options: { readonly servesAsIs?: boolean } = {}): Promise<ServedRoot> {
  const refreshesOnQuery = options.servesAsIs !== true;
  await bootstrapState(config);
  const db = openDatabase(config.resolved_state_dir);
  const isOnDisk = watchIndexFile(config.resolved_state_dir);
  const freshness = createFreshnessProbe(config, db);
  const keptRecords = createIndexRecords();
  const drain = createIndexDrain(config, turns, keptRecords);
  const sync = createIndexSync(config, db, freshness, drain, turns, undefined, keptRecords);
  const { server, tools } = createCaptureServer();
  registerAllTools(server, { db, chunkStore: new SqliteChunkStore(db), config, sessionId: randomUUID(), freshness, keptRecords, refreshesOnQuery });
  return {
    tools,
    isOnDisk,
    // Awaited from here too: a question may wait for a round that preparing began.
    beforeQuery: (reads) => refreshesOnQuery ? turns.awaited(() => sync.beforeQuery(reads)) : Promise.resolve(true),
    prepare: async () => {
      if (!refreshesOnQuery) return;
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
