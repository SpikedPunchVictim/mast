/**
 * The arithmetic of the graph scorecard (`graph-scorecard.mjs`): how two sets of keys are
 * scored against each other, and how two scorecards are compared. Pure, no I/O, tested in
 * `__tests__/scorecard-lib.test.mjs`.
 *
 * A scorecard is `{ items: { <line item>: Buckets } }`. A key names one thing mast stores
 * (a symbol, an edge, an import) by path and name, never by line or row id, so the same
 * thing has the same key in two runs. Each key of an item is in exactly one bucket:
 *
 *   agree     the reference and mast both have it
 *   wrong     mast has it, and the reference puts it somewhere else
 *   lacks     the reference has it and mast does not
 *   extra     mast has it and the reference has nothing there (symbols and imports)
 *   unjudged  mast has it and the reference cannot say
 */

export const BUCKETS = ['agree', 'wrong', 'lacks', 'extra', 'unjudged'];

const sortedUnique = (keys) => [...new Set(keys)].sort();

/** Empty buckets, for an item that is filled key by key. */
export function emptyBuckets() {
  return { agree: [], wrong: [], lacks: [], extra: [], unjudged: [] };
}

/** Score two sets of keys where a key is either present or not, with nothing to get wrong. */
export function scoreSets(referenceKeys, mastKeys) {
  const reference = new Set(referenceKeys);
  const mast = new Set(mastKeys);
  return {
    ...emptyBuckets(),
    agree: sortedUnique([...reference].filter((k) => mast.has(k))),
    lacks: sortedUnique([...reference].filter((k) => !mast.has(k))),
    extra: sortedUnique([...mast].filter((k) => !reference.has(k))),
  };
}

/** Sort and de-duplicate every bucket, so two runs of the same graph give the same file. */
export function normalise(buckets) {
  return Object.fromEntries(BUCKETS.map((b) => [b, sortedUnique(buckets[b] ?? [])]));
}

/**
 * The numbers of one row. `reference` is what the reference says exists: a thing mast has
 * wrong is one the reference has. `mast` is what mast stores.
 */
export function countsOf(buckets) {
  const n = Object.fromEntries(BUCKETS.map((b) => [b, (buckets[b] ?? []).length]));
  return {
    reference: n.agree + n.wrong + n.lacks,
    mast: n.agree + n.wrong + n.extra + n.unjudged,
    ...n,
  };
}

function stateOfEachKey(buckets) {
  const state = new Map();
  for (const b of BUCKETS) for (const key of buckets[b] ?? []) state.set(key, b);
  return state;
}

/**
 * Compare two scorecards item by item and key by key.
 *
 * Counts alone hide a trade: five keys leaving and five arriving is a delta of zero. So
 * each row also carries `moves`, every key whose bucket changed, grouped as
 * `"<before> -> <after>"` with `absent` for a key the run does not have.
 *
 * The comparison fails on any of these, and lists the keys:
 *   - `lostAgree`: a key that agreed and no longer does. A key that is gone from both
 *     sides is a loss only when the two runs scored the same files (`meta.corpus_hash`):
 *     the reference cannot have dropped it by itself, so mast lost the file or the symbol
 *     it was judged by. When the files changed it is listed as a move.
 *   - `newWrong`: a key that is wrong and was not wrong before
 *   - `newUnverified`: a key that arrives in `unjudged` or `extra`, which is something
 *     mast stores and the reference does not confirm
 *   - `refused`: the two scorecards are not of the same corpus (`meta.root`, `tsconfig`,
 *     `prefix`), either scored no file, either was built over a tsconfig with errors, or
 *     either has no `meta` or no `meta.scored_files` to check the rest against (D250).
 *   - `filesNoLongerScored`: a file the first run scored that the second did not. The
 *     reference is built over the files mast scored, so a file mast stops indexing takes
 *     its keys out of both sides, and over a changed corpus that read as a move (D249). A
 *     file deleted from the corpus is listed too: the operator says which it was.
 *   - `repeatedRowsRose`: over the same corpus, more symbol rows share a key than before
 *     (`meta.repeated_symbol_rows`). The line item for repeated keys leaves out a declared
 *     accessor pair, so a third row of one passed without this (D226).
 *   - `repeatedKeysRose`: a key with more rows than before (`meta.repeated_symbol_keys`).
 *     Over a changed corpus only a key that already repeated counts, as new code may
 *     declare a new pair; over the same corpus any key does, so two keys trading rows at
 *     an equal total are seen (D249).
 */
export function compareScorecards(before, after) {
  const refused = refusalsOf(before.meta, after.meta);
  const isSameCorpus = before.meta?.corpus_hash !== undefined && before.meta.corpus_hash === after.meta?.corpus_hash;
  const items = sortedUnique([...Object.keys(before.items), ...Object.keys(after.items)]);
  const rows = [];
  const lostAgree = [];
  const newWrong = [];
  const newUnverified = [];
  for (const item of items) {
    const was = before.items[item] ?? emptyBuckets();
    const now = after.items[item] ?? emptyBuckets();
    const wasCounts = countsOf(was);
    const nowCounts = countsOf(now);
    const delta = Object.fromEntries(Object.keys(nowCounts).map((k) => [k, nowCounts[k] - wasCounts[k]]));

    const wasState = stateOfEachKey(was);
    const nowState = stateOfEachKey(now);
    const moves = {};
    for (const key of sortedUnique([...wasState.keys(), ...nowState.keys()])) {
      const from = wasState.get(key) ?? 'absent';
      const to = nowState.get(key) ?? 'absent';
      if (from === to) continue;
      (moves[`${from} -> ${to}`] ??= []).push(key);
      if (from === 'agree' && (to !== 'absent' || isSameCorpus)) lostAgree.push({ item, key, now: to });
      if (to === 'wrong') newWrong.push({ item, key, was: from });
      if (to === 'unjudged' || to === 'extra') newUnverified.push({ item, key, was: from, now: to });
    }
    rows.push({ item, before: wasCounts, after: nowCounts, delta, moves });
  }
  const repeatedRowsRose = isSameCorpus ? repeatedRowsRise(before.meta, after.meta) : null;
  const repeatedKeysRose = repeatedKeysRise(before.meta, after.meta, isSameCorpus);
  const filesNoLongerScored = filesDropped(before.meta, after.meta);
  const pass = refused.length === 0 && lostAgree.length === 0 && newWrong.length === 0 && newUnverified.length === 0
    && repeatedRowsRose === null && repeatedKeysRose.length === 0 && filesNoLongerScored.length === 0;
  return { rows, lostAgree, newWrong, newUnverified, refused, repeatedRowsRose, repeatedKeysRose, filesNoLongerScored, pass };
}

/** Files the first card scored and the second did not, sorted. Empty when either lacks the list. */
function filesDropped(before, after) {
  if (!Array.isArray(before?.scored_files) || !Array.isArray(after?.scored_files)) return [];
  const now = new Set(after.scored_files);
  return before.scored_files.filter((f) => !now.has(f)).sort();
}

/** Keys with more repeated rows than before; see `compareScorecards` for which keys count. */
function repeatedKeysRise(before, after, isSameCorpus) {
  const was = before?.repeated_symbol_keys ?? {};
  const now = after?.repeated_symbol_keys ?? {};
  const rose = [];
  for (const key of Object.keys(now).sort()) {
    const from = was[key] ?? 0;
    if (now[key] > from && (from > 0 || isSameCorpus)) rose.push({ key, before: from, after: now[key] });
  }
  return rose;
}

/** The two counts of repeated symbol rows when the second is higher, otherwise null. */
function repeatedRowsRise(before, after) {
  const was = before?.repeated_symbol_rows;
  const now = after?.repeated_symbol_rows;
  return typeof was === 'number' && typeof now === 'number' && now > was ? { before: was, after: now } : null;
}

/** Why two scorecards cannot be compared, from their `meta`. */
function refusalsOf(before, after) {
  // D250: a card with no meta skipped every check below and every loss, and passed.
  const missing = [['first', before], ['second', after]].filter(([, m]) => m === undefined).map(([label]) => `the ${label} scorecard has no meta`);
  if (missing.length > 0) return missing;
  const reasons = [];
  for (const field of ['root', 'tsconfig', 'prefix']) {
    if (before[field] !== after[field]) reasons.push(`${field} differs: ${JSON.stringify(before[field])} and ${JSON.stringify(after[field])}`);
  }
  const empty = [['first', before], ['second', after]].filter(([, m]) => m.scored_typescript_files === 0);
  // D252: an empty card's program differs from any other, and that refusal named the wrong cause.
  if (empty.length > 0) return [...reasons, ...empty.map(([label]) => `the ${label} scorecard scored no file`)];
  for (const [label, card] of [['first', before], ['second', after]]) {
    if (!Array.isArray(card.scored_files)) reasons.push(`the ${label} scorecard does not record the files it scored; run it again with this scorer`);
  }
  // `run` writes the card and exits 2 over tsconfig errors; the exit code is not
  // what an operator reading the comparison sees (D227).
  for (const [label, card] of [['first', before], ['second', after]]) {
    if ((card.config_errors ?? []).length > 0) reasons.push(`the ${label} scorecard was built over tsconfig errors: ${card.config_errors.join(' ')}`);
  }
  reasons.push(...programRefusalsOf(before, after));
  return reasons;
}

/**
 * D203: two runs over the same files (`corpus_hash`) built programs of 1451 and 1337 files,
 * and the smaller one's reference lacked three pairs. `corpus_hash` covers the files
 * the tsconfig names, not the files the compiler pulled in (declarations, `@types`,
 * anything outside the corpus), so it cannot see this.
 *
 * Refused rather than failed: with the same inputs the program should be the same, so a
 * difference is the reference changing under the measurement, and every move in the
 * comparison is then unattributable to the change under test, not a verdict on it.
 * Checked only when the corpus is the same: when the files changed, the program is
 * expected to change with them.
 *
 * `program_files_hash` is compared when both cards have it; a card from before it was
 * recorded has only the count, which is compared instead. A card with neither is not
 * checked, because there is nothing to compare, and that is a gap and not a pass.
 */
function programRefusalsOf(before, after) {
  if (before.corpus_hash === undefined || before.corpus_hash !== after.corpus_hash) return [];
  // D251: the program is built from the files mast scored, so when those differ the
  // program differs because of mast, not the reference. The comparison then reports
  // the files and the keys lost with them instead of refusing.
  if (Array.isArray(before.scored_files) && Array.isArray(after.scored_files)
    && before.scored_files.join('\0') !== after.scored_files.join('\0')) return [];
  if (before.program_files_hash !== undefined && after.program_files_hash !== undefined) {
    return before.program_files_hash === after.program_files_hash
      ? []
      : [`the compiler's program holds a different set of files over the same corpus (${before.program_source_files ?? '?'} and ${after.program_source_files ?? '?'} files)`];
  }
  if (before.program_source_files === undefined || after.program_source_files === undefined) return [];
  return before.program_source_files === after.program_source_files
    ? []
    : [`the compiler's program holds ${before.program_source_files} and ${after.program_source_files} files over the same corpus`];
}

const COLUMNS = ['reference', 'mast', ...BUCKETS];
const pad = (text, width) => String(text).padStart(width);

/** One scorecard as a table, a row per line item. */
export function formatScorecard(card) {
  const names = Object.keys(card.items).sort();
  const width = Math.max(10, ...names.map((n) => n.length));
  const lines = [`${'line item'.padEnd(width)} ${COLUMNS.map((c) => pad(c, 9)).join(' ')}`];
  for (const name of names) {
    const counts = countsOf(card.items[name]);
    lines.push(`${name.padEnd(width)} ${COLUMNS.map((c) => pad(counts[c], 9)).join(' ')}`);
  }
  return lines.join('\n');
}

const signed = (n) => (n === 0 ? '.' : n > 0 ? `+${n}` : String(n));

/** A comparison as a table of deltas, then the keys that moved, then the verdict. */
export function formatComparison(comparison, { keysPerMove = 20 } = {}) {
  const width = Math.max(10, ...comparison.rows.map((r) => r.item.length));
  const lines = [`${'line item'.padEnd(width)} ${COLUMNS.map((c) => pad(c, 9)).join(' ')}   (after, change)`];
  for (const row of comparison.rows) {
    lines.push(`${row.item.padEnd(width)} ${COLUMNS.map((c) => pad(row.after[c], 9)).join(' ')}`);
    if (COLUMNS.some((c) => row.delta[c] !== 0)) {
      lines.push(`${''.padEnd(width)} ${COLUMNS.map((c) => pad(signed(row.delta[c]), 9)).join(' ')}`);
    }
  }
  const moved = comparison.rows.filter((r) => Object.keys(r.moves).length > 0);
  if (moved.length > 0) lines.push('', 'Keys that changed bucket:');
  for (const row of moved) {
    for (const [move, keys] of Object.entries(row.moves).sort()) {
      lines.push(`  ${row.item}: ${move} (${keys.length})`);
      for (const key of keys.slice(0, keysPerMove)) lines.push(`    ${key}`);
      if (keys.length > keysPerMove) lines.push(`    ... ${keys.length - keysPerMove} more, in the JSON`);
    }
  }
  lines.push(
    '',
    comparison.pass
      ? 'PASS: nothing that agreed was lost, and nothing new is wrong or unconfirmed.'
      : (comparison.refused ?? []).length > 0
        ? `FAIL: not comparable: ${comparison.refused.join('; ')}.`
        : `FAIL: ${comparison.lostAgree.length} that agreed no longer do, ${comparison.newWrong.length} newly wrong, ${(comparison.newUnverified ?? []).length} newly unjudged or extra${comparison.repeatedRowsRose ? `, symbol rows sharing a key rose from ${comparison.repeatedRowsRose.before} to ${comparison.repeatedRowsRose.after}` : ''}${(comparison.repeatedKeysRose ?? []).length > 0 ? `, ${comparison.repeatedKeysRose.length} key(s) gained a repeated row` : ''}${(comparison.filesNoLongerScored ?? []).length > 0 ? `, ${comparison.filesNoLongerScored.length} file(s) no longer scored` : ''}.`,
  );
  for (const r of comparison.repeatedKeysRose ?? []) lines.push(`  repeated rows: ${r.key}: ${r.before} -> ${r.after}`);
  // Deleted from the corpus, or no longer indexed by mast: only the operator can say which.
  for (const f of comparison.filesNoLongerScored ?? []) lines.push(`  no longer scored (deleted, or mast stopped indexing it): ${f}`);
  return lines.join('\n');
}

const SCRIPTS_BESIDE = [['.d.ts', ['.js', '.jsx']], ['.d.mts', ['.mjs']], ['.d.cts', ['.cjs']]];

/**
 * The script a declaration file describes, when `hasFile` says one sits beside it, and
 * `path` otherwise. The compiler names `lib.d.ts` for a call into `lib.js`; the function
 * is in `lib.js`, and that is where mast's edge ends (D162).
 */
export function sourceBesideDeclaration(path, hasFile) {
  for (const [declaration, scripts] of SCRIPTS_BESIDE) {
    if (!path.endsWith(declaration)) continue;
    const stem = path.slice(0, -declaration.length);
    return scripts.map((extension) => stem + extension).find(hasFile) ?? path;
  }
  return path;
}

/**
 * The markers carrying more than one RE_EXPORTS edge, by the marker's id.
 *
 * A marker is one file's re-export of one name from one module, and mast stores
 * the declaration that reaches rather than the statement's own target — measured
 * on 2026-10-15, every route lands on the declaration, whether the re-export was
 * by name, through a star barrel, or of a name imported on another line. So one
 * edge per marker is what a correct graph has, and a second is one too many
 * whichever it reaches.
 *
 * It needs naming apart from the ends because the item that scores a chain's end
 * cannot see it: an edge back to a marker whose own chain ends on the same
 * declaration — the right one — agrees there and passes (D248).
 */
export function severalEdgesPerMarker(edges) {
  const counts = new Map();
  for (const e of edges) counts.set(e.from_id, (counts.get(e.from_id) ?? 0) + 1);
  return [...counts].filter(([, count]) => count > 1).map(([fromId]) => fromId);
}

/** Hops followed from a marker before the walk gives up, as a cycle of markers would never end. */
const MAX_RE_EXPORT_HOPS = 8;

/**
 * Every declaration a RE_EXPORTS marker reaches, following an edge that ends on
 * another marker on to that marker's edges. `edges` are `{from_id, to_id}`
 * RE_EXPORTS rows; `symbolById` maps an id to a row with `kind`. One entry per
 * end reached: `{ fromId, endId }`, where the end is a marker when the chain
 * stops on one.
 *
 * Every edge of a marker is followed: a Map keyed by the marker kept the edge
 * stored last, so a wrong second edge was hidden or the right one reported as
 * lacking, depending on row order (D225).
 */
export function reExportEnds(edges, symbolById) {
  const next = new Map();
  for (const e of edges) (next.get(e.from_id) ?? next.set(e.from_id, []).get(e.from_id)).push(e.to_id);
  const ends = [];
  for (const [fromId, targets] of next) {
    const seen = new Set();
    // The markers on the path being walked. An edge back to one of them closes a cycle,
    // which no correct chain has, so it is reported as an end on that marker. Returning
    // on any seen id, as D225's walk did, hid it (D248); a declaration reached along a
    // second path is still reported once.
    const onPath = new Set([fromId]);
    const walk = (id, hops) => {
      const row = symbolById.get(id);
      if (row === undefined) return;
      if (onPath.has(id)) {
        ends.push({ fromId, endId: id });
        return;
      }
      if (seen.has(id)) return;
      seen.add(id);
      if (row.kind === 'export' && next.has(id) && hops < MAX_RE_EXPORT_HOPS) {
        onPath.add(id);
        for (const to of next.get(id)) walk(to, hops + 1);
        onPath.delete(id);
        return;
      }
      ends.push({ fromId, endId: id });
    };
    for (const to of targets) walk(to, 1);
  }
  return ends;
}
