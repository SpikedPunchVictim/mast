// s01 analysis. Reads the raw jsonl written by run-arms.mjs and prints the report tables.
// Pure arithmetic over the raw rows; no index access, no search.
//
// usage (from the repo root): node <this> <corpus> <raw.jsonl> [--real]
//
// Intervals: a percentile cluster bootstrap (B=2000, seed 20261014), clusters = target file, over the
// per-query paired quantity. eval/e1-stats.mjs is NOT used: its estimators (olsFit, hc3SlopeSe,
// cr1SlopeSe, wildClusterBootstrap) are all OLS-SLOPE estimators for the E1 scaling ladder, and this
// spike has no slope; the quantities here are means and proportions of per-query indicators.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const [corpus, rawFile, flag] = process.argv.slice(2);
const REAL = flag === '--real';
const { isEligiblePrimaryTerm } = await import(pathToFileURL(resolve('dist/search/declex.js')).href);
const rows = readFileSync(rawFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pct = (x, d = 1) => (x === null || Number.isNaN(x) ? 'n/a' : (100 * x).toFixed(d) + '%');
const f3 = (x) => (x === null || Number.isNaN(x) ? 'n/a' : x.toFixed(3));

// mean of f over rows, with a cluster-bootstrap percentile interval
function meanCI(rs, f, B = 2000) {
  if (rs.length === 0) return { n: 0, mean: NaN, lo: NaN, hi: NaN, g: 0 };
  const byC = new Map();
  for (const r of rs) { const c = r.target_file ?? r.query; const e = byC.get(c) ?? { s: 0, n: 0 }; e.s += f(r); e.n += 1; byC.set(c, e); }
  const cl = [...byC.values()];
  const tot = cl.reduce((a, c) => a + c.s, 0);
  const mean = tot / rs.length;
  const rng = mulberry32(20261014);
  const draws = [];
  for (let b = 0; b < B; b++) { let s = 0, n = 0; for (let i = 0; i < cl.length; i++) { const c = cl[Math.floor(rng() * cl.length)]; s += c.s; n += c.n; } draws.push(s / n); }
  draws.sort((a, b) => a - b);
  return { n: rs.length, mean, lo: draws[Math.floor(0.025 * B)], hi: draws[Math.floor(0.975 * B) - 1], g: cl.length };
}
const fmtCI = (c, asPct = true) => c.n === 0 ? 'n=0' :
  (asPct ? `${pct(c.mean)} [${pct(c.lo)}, ${pct(c.hi)}]` : `${f3(c.mean)} [${f3(c.lo)}, ${f3(c.hi)}]`) + ` n=${c.n} clusters=${c.g}`;

const isDoc = (r) => r.chunk_type === 'doc';
const inWin = (r, arm) => r[arm].top10.some((x) => `${x.key}` === `${r.target_file}:${r.target_line}`);
// Target rank: window position if present; else the limit-50 position floored at 11; else 51 (censored).
function rank(r, arm) {
  const tk = `${r.target_file}:${r.target_line}`;
  const i = r[arm].top10.findIndex((x) => x.key === tk);
  if (i >= 0) return i + 1;
  if (r[arm].target_rank_50 !== null) return Math.max(11, r[arm].target_rank_50);
  return 51;
}
const docsIn = (r, arm) => r[arm].top10.filter(isDoc).length;

function classify(x, r) {
  const name = r.target_symbol ? r.target_symbol.split('.').pop().toLowerCase() : null;
  if (x.key === `${r.target_file}:${r.target_line}`) return 'target';
  if (x.chunk_type === 'export') return 'export chunk';
  const sameName = name !== null && x.symbol_name && x.symbol_name.split('.').pop().toLowerCase() === name;
  if (x.chunk_type !== 'block' && sameName) return 'declaration, same name as target';
  if (x.mentions_name === null) return 'unclassified (no target name, real query)';
  if (x.chunk_type === 'block') return x.mentions_name ? 'block chunk mentioning the name' : 'block chunk, no mention';
  return x.mentions_name ? 'call site / body mention (declaration of another symbol)' : 'declaration of another symbol, no mention of the name';
}

function report(rs, label) {
  const out = [];
  out.push(`--- ${label}  (queries n=${rs.length}, target files ${new Set(rs.map((r) => r.target_file)).size})`);
  if (rs.length === 0) return out.join('\n');
  const ci = (f, p = true) => fmtCI(meanCI(rs, f), p);
  out.push(`  recall@10   ALL  ${ci((r) => +inWin(r, 'ALL'))}`);
  out.push(`              CODE ${ci((r) => +inWin(r, 'CODE'))}`);
  out.push(`  CODE-ALL (paired) ${ci((r) => +inWin(r, 'CODE') - +inWin(r, 'ALL'))}`);
  out.push(`  MRR@10      ALL  ${ci((r) => { const k = rank(r, 'ALL'); return k <= 10 ? 1 / k : 0; }, false)}`);
  out.push(`              CODE ${ci((r) => { const k = rank(r, 'CODE'); return k <= 10 ? 1 / k : 0; }, false)}`);
  out.push(`  target at rank 1   ALL ${pct(rs.filter((r) => rank(r, 'ALL') === 1).length / rs.length)} (${rs.filter((r) => rank(r, 'ALL') === 1).length}/${rs.length})   CODE ${pct(rs.filter((r) => rank(r, 'CODE') === 1).length / rs.length)} (${rs.filter((r) => rank(r, 'CODE') === 1).length}/${rs.length})`);
  const both = rs.filter((r) => rank(r, 'ALL') <= 50 && rank(r, 'CODE') <= 50);
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };
  out.push(`  median target rank (ranks censored at 51; target absent from the 50-list counts as 51): ALL ${med(rs.map((r) => rank(r, 'ALL')))}  CODE ${med(rs.map((r) => rank(r, 'CODE')))}`);
  const t2x2 = { both: 0, codeOnly: 0, allOnly: 0, neither: 0 };
  for (const r of rs) { const a = inWin(r, 'ALL'), c = inWin(r, 'CODE'); if (a && c) t2x2.both++; else if (c) t2x2.codeOnly++; else if (a) t2x2.allOnly++; else t2x2.neither++; }
  out.push(`  target in top 10: both ${t2x2.both}   CODE only ${t2x2.codeOnly}   ALL only ${t2x2.allOnly}   neither ${t2x2.neither}   (of ${rs.length})`);
  // displacement of the target
  const worse = rs.filter((r) => rank(r, 'ALL') > rank(r, 'CODE'));
  const better = rs.filter((r) => rank(r, 'ALL') < rank(r, 'CODE'));
  const worseDocs = worse.filter((r) => r.ALL.top10.slice(0, Math.max(0, rank(r, 'ALL') - 1)).some(isDoc));
  out.push(`  target rank worse in ALL than CODE: ${worse.length}/${rs.length}  (a doc sits above it in ALL's window: ${worseDocs.length}; no doc above it in the window: ${worse.length - worseDocs.length})`);
  out.push(`  target rank BETTER in ALL than CODE: ${better.length}/${rs.length}   <- ordering noise / tie floor, same units as the line above`);
  const pushed = rs.filter((r) => inWin(r, 'CODE') && !inWin(r, 'ALL'));
  out.push(`  target pushed out of the top 10 (in CODE window, not in ALL window): ${pushed.length}/${rs.length}; of these, ALL window held >=1 doc: ${pushed.filter((r) => docsIn(r, 'ALL') > 0).length}`);
  const meanDelta = worse.length ? worse.reduce((a, r) => a + Math.min(rank(r, 'ALL'), 51) - rank(r, 'CODE'), 0) / worse.length : NaN;
  out.push(`  mean rank loss among the ${worse.length} worse-in-ALL queries: ${f3(meanDelta)} places (censored at 51)`);
  // doc share
  const shareAll = rs.reduce((a, r) => a + docsIn(r, 'ALL'), 0), slotsAll = rs.reduce((a, r) => a + r.ALL.top10.length, 0);
  out.push(`  doc share of ALL top-10 slots: ${pct(shareAll / slotsAll)} (${shareAll}/${slotsAll} slots, pooled)   per-query mean ${fmtCI(meanCI(rs, (r) => docsIn(r, 'ALL') / Math.max(1, r.ALL.top10.length)))}`);
  out.push(`  queries with >=1 doc in ALL top-10: ${rs.filter((r) => docsIn(r, 'ALL') > 0).length}/${rs.length}   CODE window docs (must be 0): ${rs.reduce((a, r) => a + docsIn(r, 'CODE'), 0)}   queries where CODE returned <10: ${rs.filter((r) => r.CODE.top10.length < 10).length}   ALL returned <10: ${rs.filter((r) => r.ALL.top10.length < 10).length}`);
  out.push(`  ranker D fired (ALL arm): ${rs.filter((r) => r.ALL.d_fired).length}/${rs.length}`);
  return out.join('\n');
}

function displaced(rs, label) {
  // Code results that are in CODE's window but not in ALL's: what the docs' slots took away.
  const cats = new Map();
  let total = 0, qn = 0;
  for (const r of rs) {
    const allKeys = new Set(r.ALL.top10.map((x) => x.key));
    const d = r.CODE.top10.filter((x) => !allKeys.has(x.key));
    if (d.length === 0) continue;
    qn++;
    for (const x of d) { const c = classify(x, r); cats.set(c, (cats.get(c) ?? 0) + 1); total++; }
  }
  const types = new Map();
  const ranks = [];
  for (const r of rs) { const allKeys = new Set(r.ALL.top10.map((x) => x.key));
    for (const x of r.CODE.top10) if (!allKeys.has(x.key)) { types.set(x.chunk_type, (types.get(x.chunk_type) ?? 0) + 1); ranks.push(x.rank); } }
  const out = [`--- displaced code results, ${label}: ${total} results in CODE's top 10 absent from ALL's top 10, across ${qn} of ${rs.length} queries`];
  for (const [c, n] of [...cats.entries()].sort((a, b) => b[1] - a[1])) out.push(`  ${String(n).padStart(5)}  ${pct(n / Math.max(1, total))}  ${c}`);
  out.push(`  by chunk_type: ${[...types.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  ranks.sort((a, b) => a - b);
  out.push(`  CODE-window rank of the displaced results: median ${ranks.length ? ranks[Math.floor((ranks.length - 1) / 2)] : 'n/a'}; at rank >=6: ${ranks.filter((k) => k >= 6).length}/${ranks.length}; at rank 1-3: ${ranks.filter((k) => k <= 3).length}/${ranks.length}`);
  // Residual: how many of those are accounted for by a doc slot (ALL window docs) rather than reorder
  const docSlots = rs.reduce((a, r) => a + docsIn(r, 'ALL'), 0);
  out.push(`  (ALL windows held ${docSlots} doc slots in total; displaced code results can exceed or fall short of that because ALL also contains code results CODE ranks differently)`);
  return out.join('\n');
}

const scrub = (s) => s.replaceAll('/Users/spikedpunchvictim/.claude/jobs/ce306a60/tmp', '$T').replaceAll('/Users/spikedpunchvictim/projects/mast', '$R');
const lines = [];
lines.push(`=== corpus ${corpus}${REAL ? ' (REAL agent queries; no target)' : ''} ===`);
if (REAL) {
  for (const r of rows) {
    const docs = r.ALL.top10.filter(isDoc).length;
    const allKeys = new Set(r.ALL.top10.map((x) => x.key));
    const disp = r.CODE.top10.filter((x) => !allKeys.has(x.key));
    lines.push(`  #${r.metrics_id}  ALL docs ${docs}/${r.ALL.top10.length}  CODE-only results ${disp.length} [${disp.map((x) => x.chunk_type).join(',')}]  q="${r.query}"`);
  }
  const d = rows.reduce((a, r) => a + r.ALL.top10.filter(isDoc).length, 0), s = rows.reduce((a, r) => a + r.ALL.top10.length, 0);
  lines.push(`  pooled doc share of ALL top-10: ${d}/${s} = ${pct(d / s)}   queries with >=1 doc: ${rows.filter((r) => r.ALL.top10.some(isDoc)).length}/${rows.length}`);
  const types = new Map();
  for (const r of rows) { const k = new Set(r.ALL.top10.map((x) => x.key)); for (const x of r.CODE.top10) if (!k.has(x.key)) types.set(x.chunk_type, (types.get(x.chunk_type) ?? 0) + 1); }
  lines.push(`  displaced code results by chunk_type: ${[...types.entries()].map(([k, v]) => `${k} ${v}`).join(', ')}`);
} else {
  lines.push(report(rows, 'ALL SHAPES'));
  for (const sh of ['bare', 'sig', 'nbr']) lines.push(report(rows.filter((r) => r.shape === sh), `shape=${sh}`));
  const elig = (r) => r.query.match(/[A-Za-z0-9_$]+/g)?.some(isEligiblePrimaryTerm) ?? false;
  lines.push(report(rows.filter(elig), 'strata: query has a D-eligible term'));
  lines.push(report(rows.filter((r) => !elig(r)), 'strata: NO D-eligible term (D silent by construction)'));
  lines.push(report(rows.filter((r) => r.same_name_declarations === 1), 'strata: target name unique among declarations'));
  lines.push(report(rows.filter((r) => r.same_name_declarations > 1), 'strata: target name shared with >=1 other declaration'));
  lines.push(report(rows.filter((r) => r.ALL.top10.length === 10), 'strata: ALL window is full (10 results), so a doc can displace something'));
  lines.push(report(rows.filter((r) => docsIn(r, 'ALL') > 0), 'strata: ALL window holds >=1 doc'));
  lines.push(displaced(rows, 'all shapes'));
  lines.push(displaced(rows.filter((r) => docsIn(r, 'ALL') > 0), 'queries whose ALL window holds >=1 doc'));
  lines.push(displaced(rows.filter((r) => r.shape === 'bare'), 'shape=bare'));
  const hit = rows.filter((r) => rank(r, 'ALL') > rank(r, 'CODE')).slice(0, 12);
  lines.push(`--- examples: target ranked worse in ALL (up to 12, in file order)`);
  for (const r of hit) {
    const docsAbove = r.ALL.top10.slice(0, Math.max(0, Math.min(rank(r, 'ALL'), 11) - 1)).filter(isDoc);
    lines.push(`  [${r.shape}] "${r.query}"  target ${r.target_file}:${r.target_line}  rank ALL ${rank(r, 'ALL')} vs CODE ${rank(r, 'CODE')}  docs above it in ALL: ${docsAbove.map((x) => x.file_path).join('; ') || 'none in window'}`);
  }
}
console.log(scrub(lines.join('\n')));
