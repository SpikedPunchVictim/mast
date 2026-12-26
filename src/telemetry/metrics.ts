import { sql } from 'kysely';
import type { Db } from '../graph/db.js';
import type { ToolStats } from '../ast/types.js';
import type { DeclexTelemetry } from '../search/fused.js';

// ---------------------------------------------------------------------------
// Metrics persistence
// ---------------------------------------------------------------------------

export interface RecordToolCallOptions {
  readonly toolName: string;
  readonly tokensReturned: number;
  readonly tokensFullFileBound: number;
  readonly durationMs: number;
  readonly sessionId: string;
  readonly status: 'ok' | 'stale_returned' | 'error';
  /** Pre-serialised via {@link buildArgsJson}. Omitted for tools that don't yet record argument identity. */
  readonly argsJson?: string;
  /** Pre-serialised via {@link buildResultsJson}. Omitted for tools that don't yet record result identity. */
  readonly resultsJson?: string;
  /** Pre-serialised via {@link buildDeclexJson}. Omitted when ranker D did not fire or the flag was off. */
  readonly declexJson?: string;
}

const heldCalls = new WeakMap<Db, RecordToolCallOptions[]>();

/** How long a one-shot command waits for a writer before its call goes uncounted. */
const HELD_CALLS_WAIT_MS = 100;

/**
 * For a command that closes the database once it has its answer: the tools do
 * not wait for their record, so it would be lost with the connection (D387).
 */
export function holdToolCalls(db: Db): void {
  heldCalls.set(db, []);
}

/** Writes what {@link holdToolCalls} kept. A failure loses the record, never the answer. */
export async function writeHeldToolCalls(db: Db): Promise<void> {
  const held = heldCalls.get(db) ?? [];
  heldCalls.delete(db);
  if (held.length === 0) return;
  try {
    await sql`PRAGMA busy_timeout = ${sql.lit(HELD_CALLS_WAIT_MS)}`.execute(db);
    for (const call of held) await recordToolCall(db, call);
  } catch {
    // As in a server, where the write is made in the background: the answer stands.
  }
}

/**
 * Persist a single tool-call record to `metrics` and upsert the
 * `metrics_daily` roll-up row for today.
 *
 * The write is fire-and-forget from the caller's perspective; any DB error
 * is swallowed so a metrics failure never breaks a tool response.
 */
export async function recordToolCall(
  db: Db,
  options: RecordToolCallOptions,
): Promise<void> {
  const held = heldCalls.get(db);
  if (held !== undefined) {
    held.push(options);
    return;
  }
  const now = Date.now() / 1000; // unix epoch seconds
  const day = new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'

  await db
    .insertInto('metrics')
    .values({
      tool_name:                    options.toolName,
      call_timestamp:               now,
      tokens_returned:              options.tokensReturned,
      tokens_full_file_upper_bound: options.tokensFullFileBound,
      duration_ms:                  options.durationMs,
      // Stage 7.2 (IMPLEMENTATION_PLAN.md "Stage 7: Vector-store deletion"):
      // no code produces a search mode any more (the vector leg it used to
      // distinguish from lexical is gone), so every new row writes NULL. The
      // COLUMN stays — pre-Stage-7 rows carry 'hybrid'/'lexical' and remain
      // readable for historical queries.
      mode:                         null,
      session_id:                   options.sessionId,
      status:                       options.status,
      args_json:                    options.argsJson ?? null,
      results_json:                 options.resultsJson ?? null,
      declex_json:                  options.declexJson ?? null,
    })
    .execute();

  // Upsert today's roll-up row.
  await db
    .insertInto('metrics_daily')
    .values({
      day,
      tool_name:             options.toolName,
      calls:                 1,
      tokens_returned_total: options.tokensReturned,
      tokens_full_file_total: options.tokensFullFileBound,
      avg_duration_ms:       options.durationMs,
    })
    .onConflict((oc) =>
      oc.columns(['day', 'tool_name']).doUpdateSet((eb) => ({
        calls:                 sql`${eb.ref('excluded.calls')} + metrics_daily.calls`,
        tokens_returned_total: sql`${eb.ref('excluded.tokens_returned_total')} + metrics_daily.tokens_returned_total`,
        tokens_full_file_total: sql`${eb.ref('excluded.tokens_full_file_total')} + metrics_daily.tokens_full_file_total`,
        // Incremental running average: (old_avg * old_n + new_val) / (old_n + 1)
        avg_duration_ms: sql`(metrics_daily.avg_duration_ms * metrics_daily.calls + ${eb.ref('excluded.avg_duration_ms')}) / (metrics_daily.calls + 1)`,
      })),
    )
    .execute();
}

// ---------------------------------------------------------------------------
// Aggregation queries
// ---------------------------------------------------------------------------

export interface MetricsSummary {
  readonly tool_name: string;
  readonly calls: number;
  readonly tokens_returned_total: number;
  readonly tokens_full_file_total: number;
  readonly avg_duration_ms: number;
  readonly efficiency_ratio: number;
}

interface CallTotals {
  readonly tool_name: string;
  readonly calls: number;
  readonly tokens_returned_total: number;
  readonly tokens_full_file_total: number;
  readonly avg_duration_ms: number;
}

/** One row per tool, from totals of any number of days. */
function summarise(totals: readonly CallTotals[]): MetricsSummary[] {
  const byTool = new Map<string, CallTotals>();
  for (const row of totals) {
    const sum = byTool.get(row.tool_name);
    const calls = row.calls + (sum?.calls ?? 0);
    byTool.set(row.tool_name, {
      tool_name: row.tool_name,
      calls,
      tokens_returned_total: row.tokens_returned_total + (sum?.tokens_returned_total ?? 0),
      tokens_full_file_total: row.tokens_full_file_total + (sum?.tokens_full_file_total ?? 0),
      avg_duration_ms: (row.avg_duration_ms * row.calls + (sum?.avg_duration_ms ?? 0) * (sum?.calls ?? 0)) / calls,
    });
  }
  return [...byTool.values()]
    .sort((x, y) => (x.tool_name < y.tool_name ? -1 : 1))
    .map((row) => ({
      ...row,
      efficiency_ratio: row.tokens_full_file_total > 0 ? 1 - row.tokens_returned_total / row.tokens_full_file_total : 0,
    }));
}

/**
 * The calls since a moment, by tool, those `mast metrics --rollup` deleted the
 * rows of included (D388). `metrics_daily` counts every call as it is made, so
 * for a whole day it knows at least as much as the rows still kept. The day the
 * window begins in is counted from the rows alone, as a total of it would take
 * in calls from before the window.
 */
export async function queryMetricsSummary(
  db: Db,
  sinceMs: number,
  toolName?: string,
): Promise<MetricsSummary[]> {
  const since = Math.max(0, sinceMs);
  const kept = await db
    .selectFrom('metrics')
    .select((eb) => [
      sql<string>`date(call_timestamp, 'unixepoch')`.as('day'),
      'tool_name',
      eb.fn.count<number>('id').as('calls'),
      eb.fn.sum<number>('tokens_returned').as('tokens_returned_total'),
      eb.fn.sum<number>('tokens_full_file_upper_bound').as('tokens_full_file_total'),
      eb.fn.avg<number>('duration_ms').as('avg_duration_ms'),
    ])
    .where('call_timestamp', '>=', since / 1000)
    .$if(toolName !== undefined, (q) => q.where('tool_name', '=', toolName ?? ''))
    .groupBy(['day', 'tool_name'])
    .execute();
  const daily = await db
    .selectFrom('metrics_daily')
    .select(['day', 'tool_name', 'calls', 'tokens_returned_total', 'tokens_full_file_total', 'avg_duration_ms'])
    .where('day', '>', new Date(since).toISOString().slice(0, 10))
    .$if(toolName !== undefined, (q) => q.where('tool_name', '=', toolName ?? ''))
    .execute();

  const byDay = new Map(kept.map((row) => [`${row.day} ${row.tool_name}`, row]));
  for (const row of daily) {
    const key = `${row.day} ${row.tool_name}`;
    if (row.calls > (byDay.get(key)?.calls ?? 0)) byDay.set(key, row);
  }
  return summarise([...byDay.values()]);
}

// ---------------------------------------------------------------------------
// Duration percentiles (D6, IMPLEMENTATION_PLAN.md Stage 4 "D6 RESCOPE"
// deliverable 1) — `mast metrics --by-tool` shows only `avg_duration_ms`
// today, which hides tail latency (would have caught F8's 28s outlier, per
// the rescope's per-row verdict).
// ---------------------------------------------------------------------------

/** A tool's p50/p95 call duration, in milliseconds. */
export interface DurationPercentiles {
  readonly p50: number;
  readonly p95: number;
}

/**
 * Nearest-rank percentile (no interpolation): sort ascending, then for
 * percentile P take the value at rank `ceil(P/100 * N)` (1-indexed).
 *
 * Chosen over interpolated definitions (linear/R-7 etc.) because §14.9
 * explicitly declines to assert an SLA on this data — the interpolation
 * precision those methods buy is not needed for a human-readable CLI table,
 * and nearest-rank is the simplest definition that avoids an
 * interpolation-method debate. Returns `{p50: 0, p95: 0}` for an empty input
 * rather than throwing — matches this module's fire-and-forget discipline
 * (a metrics computation must never crash a caller).
 */
export function computeDurationPercentiles(durationsMs: readonly number[]): DurationPercentiles {
  if (durationsMs.length === 0) return { p50: 0, p95: 0 };

  const sorted = [...durationsMs].sort((a, b) => a - b);
  const rankValue = (percentile: number): number => {
    const rank = Math.ceil((percentile / 100) * sorted.length);
    const index = Math.min(Math.max(rank - 1, 0), sorted.length - 1);
    return sorted[index]!;
  };

  return { p50: rankValue(50), p95: rankValue(95) };
}

export interface MetricsSummaryWithPercentiles extends MetricsSummary {
  /** Null when every call counted has been rolled up: a daily total has no durations of its own. */
  readonly p50_duration_ms: number | null;
  readonly p95_duration_ms: number | null;
}

/**
 * Same aggregation as {@link queryMetricsSummary}, plus per-tool p50/p95
 * duration percentiles.
 *
 * better-sqlite3's default build has no SQL percentile aggregate, so this
 * fetches the window's raw `duration_ms` values (one extra query) and
 * computes percentiles in JS per tool group via
 * {@link computeDurationPercentiles}. Safe at the row counts this table
 * actually holds: §14.4's rotation policy bounds the raw `metrics` table to
 * roughly 1,500 rows/day pre-rollup, i.e. thousands of rows at most for any
 * realistic `--since` window — well within "fetch and sort in JS" territory.
 */
export async function queryMetricsSummaryWithPercentiles(
  db: Db,
  sinceMs: number,
  toolName?: string,
): Promise<readonly MetricsSummaryWithPercentiles[]> {
  const base = await queryMetricsSummary(db, sinceMs, toolName);
  if (base.length === 0) return [];

  const sinceEpochSec = sinceMs / 1000;
  let durationQuery = db
    .selectFrom('metrics')
    .select(['tool_name', 'duration_ms'])
    .where('call_timestamp', '>=', sinceEpochSec);
  if (toolName !== undefined) {
    durationQuery = durationQuery.where('tool_name', '=', toolName);
  }
  const durationRows = await durationQuery.execute();

  const durationsByTool = new Map<string, number[]>();
  for (const row of durationRows) {
    const existing = durationsByTool.get(row.tool_name);
    if (existing !== undefined) existing.push(row.duration_ms);
    else durationsByTool.set(row.tool_name, [row.duration_ms]);
  }

  return base.map((summary) => {
    const durations = durationsByTool.get(summary.tool_name);
    if (durations === undefined) return { ...summary, p50_duration_ms: null, p95_duration_ms: null };
    const { p50, p95 } = computeDurationPercentiles(durations);
    return { ...summary, p50_duration_ms: p50, p95_duration_ms: p95 };
  });
}

/**
 * When the first call that a summary could count was made, or null for none.
 * A rolled-up day is known by its date only.
 */
export async function firstCallAt(db: Db, sessionId?: string): Promise<Date | null> {
  const kept = await db
    .selectFrom('metrics')
    .select((eb) => eb.fn.min<number | null>('call_timestamp').as('at'))
    .$if(sessionId !== undefined, (q) => q.where('session_id', '=', sessionId ?? ''))
    .executeTakeFirst();
  const day = sessionId === undefined
    ? await db.selectFrom('metrics_daily').select((eb) => eb.fn.min<string | null>('day').as('at')).executeTakeFirst()
    : undefined;
  const times = [
    ...(kept?.at != null ? [kept.at * 1000] : []),
    ...(day?.at != null && (kept?.at == null || day.at < new Date(kept.at * 1000).toISOString().slice(0, 10)) ? [Date.parse(day.at)] : []),
  ];
  return times.length === 0 ? null : new Date(Math.min(...times));
}

/**
 * Aggregate `metrics` rows for a single session, from a moment on if one is given.
 */
export async function querySessionSummary(
  db: Db,
  sessionId: string,
  sinceMs = 0,
): Promise<MetricsSummary[]> {
  const rows = await db
    .selectFrom('metrics')
    .select((eb) => [
      'tool_name',
      eb.fn.count<number>('id').as('calls'),
      eb.fn.sum<number>('tokens_returned').as('tokens_returned_total'),
      eb.fn.sum<number>('tokens_full_file_upper_bound').as('tokens_full_file_total'),
      eb.fn.avg<number>('duration_ms').as('avg_duration_ms'),
    ])
    .where('session_id', '=', sessionId)
    .where('call_timestamp', '>=', sinceMs / 1000)
    .groupBy('tool_name')
    .orderBy('tool_name', 'asc')
    .execute();

  return summarise(rows);
}

// ---------------------------------------------------------------------------
// Rotation helpers
// ---------------------------------------------------------------------------

/**
 * Collapse raw `metrics` rows older than `keepDays` into `metrics_daily`
 * (the roll-up already exists) and delete the raw rows.
 *
 * Safe to call repeatedly — idempotent.
 */
export async function rollupMetrics(db: Db, keepDays = 7): Promise<number> {
  const cutoffSec = (Date.now() - keepDays * 86_400_000) / 1000;
  const result = await db
    .deleteFrom('metrics')
    .where('call_timestamp', '<', cutoffSec)
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}

/**
 * Delete `metrics_daily` rows older than `keepDays` days.
 */
export async function vacuumMetrics(db: Db, keepDays = 90): Promise<number> {
  const cutoff = new Date(Date.now() - keepDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const result = await db
    .deleteFrom('metrics_daily')
    .where('day', '<', cutoff)
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}

// ---------------------------------------------------------------------------
// ToolStats builder
// ---------------------------------------------------------------------------

/**
 * Build a `ToolStats` block from raw measurements.
 *
 * Attached to every read-tool response so consumers can track token savings.
 */
export function buildToolStats(
  toolName: string,
  tokensReturned: number,
  tokensFullFileBound: number,
  filesReferenced: readonly string[],
  durationMs: number,
): ToolStats {
  const efficiency =
    tokensFullFileBound > 0
      ? 1 - tokensReturned / tokensFullFileBound
      : 0;

  return {
    tool: toolName,
    tokens_returned: tokensReturned,
    tokens_full_file_upper_bound: tokensFullFileBound,
    files_referenced: filesReferenced,
    efficiency_ratio: efficiency,
    duration_ms: durationMs,
  };
}

// ---------------------------------------------------------------------------
// Capsule instrumentation — argument/result identity (§14.3, §P 2026-07-15)
//
// Makes the "linked chain" measurable: did a later mast_signature/mast_exports
// call target a symbol/file that an earlier mast_search returned in the same
// session? Neither helper throws — a malformed identity payload must never
// break a tool response, same discipline as the rest of the metrics path.
// ---------------------------------------------------------------------------

/** A single `{file_path, symbol_name}` identity pair returned by a read tool, in rank order. */
export interface ResultIdentity {
  readonly file_path: string;
  readonly symbol_name: string | null;
}

const ARGS_JSON_CHAR_CAP = 1_000;
const RESULTS_JSON_ENTRY_CAP = 20;

/**
 * Serialise the salient tool arguments for `metrics.args_json`, capped at
 * {@link ARGS_JSON_CHAR_CAP} characters.
 *
 * `JSON.stringify` already drops `undefined`-valued properties, so passing
 * the tool's raw zod-parsed input captures "query + filters" (or
 * "symbol/file_path") without extra bookkeeping at each call site.
 *
 * When the serialised form exceeds the cap, the truncation is stated
 * honestly in the payload itself (`_truncated`, `original_length`) rather
 * than silently cutting the string — an un-labelled truncated JSON string
 * would also risk being invalid JSON.
 */
export function buildArgsJson(args: Record<string, unknown>, capChars = ARGS_JSON_CHAR_CAP): string {
  const full = JSON.stringify(args);
  if (full.length <= capChars) return full;

  const wrap = (previewLen: number): string =>
    JSON.stringify({
      _truncated: true,
      original_length: full.length,
      preview: full.slice(0, previewLen),
    });

  // `preview` is a slice of an already-JSON-encoded string, so it can contain
  // quote/backslash characters that need escaping once re-embedded as a JSON
  // string value — a fixed-length guess can overshoot the cap. Shrink
  // iteratively by the observed overflow instead; the max() clamp guarantees
  // termination even if a shrink step's escaping happens to net zero.
  let previewLen = Math.max(0, capChars - wrap(0).length);
  let wrapped = wrap(previewLen);
  while (wrapped.length > capChars && previewLen > 0) {
    previewLen = Math.max(0, previewLen - (wrapped.length - capChars));
    wrapped = wrap(previewLen);
  }
  return wrapped;
}

/**
 * Serialise result identity pairs for `metrics.results_json`, capped at
 * {@link RESULTS_JSON_ENTRY_CAP} entries.
 *
 * Rank order is preserved. When the list exceeds the cap, a final
 * `{"_truncated": N}` element (N = the number of dropped entries) is
 * appended rather than silently dropping them — mirrors {@link buildArgsJson}'s
 * honesty rule.
 */
export function buildResultsJson(
  identities: readonly ResultIdentity[],
  cap = RESULTS_JSON_ENTRY_CAP,
): string {
  if (identities.length <= cap) return JSON.stringify(identities);

  const kept = identities.slice(0, cap);
  const droppedCount = identities.length - cap;
  return JSON.stringify([...kept, { _truncated: droppedCount }]);
}

// ---------------------------------------------------------------------------
// D-fire telemetry — `metrics.declex_json` (Stage 6.3, M2 decision memo
// condition 3: the input signal for the F18 kill-switch and re-entry
// criteria).
// ---------------------------------------------------------------------------

const DECLEX_JSON_ENTRY_CAP = 10;

/**
 * Serialise ranker D's fire telemetry for `metrics.declex_json`, capping
 * `window_effects` at {@link DECLEX_JSON_ENTRY_CAP} entries.
 *
 * Truncation shape: a top-level `_truncated: <dropped count>` field is set
 * (nothing appended to `window_effects` itself) — {@link buildArgsJson}'s
 * convention of a top-level marker rather than {@link buildResultsJson}'s
 * appended-sentinel-element, because `window_effects` here is one field of a
 * larger diagnostics object (fired/top_match_channel/candidate_count sit
 * alongside it), not a bare list — a marker mixed into the array would be
 * indistinguishable from a real (malformed) effect on parse.
 */
export function buildDeclexJson(telemetry: DeclexTelemetry, capEntries = DECLEX_JSON_ENTRY_CAP): string {
  const { window_effects, ...rest } = telemetry;
  if (window_effects.length <= capEntries) {
    return JSON.stringify({ ...rest, window_effects });
  }

  const droppedCount = window_effects.length - capEntries;
  return JSON.stringify({
    ...rest,
    window_effects: window_effects.slice(0, capEntries),
    _truncated: droppedCount,
  });
}
