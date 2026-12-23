#!/usr/bin/env node
/**
 * Benchmark — how big is a repository, how long does mast take to index it, and how long
 * does an agent wait for an answer? The source of the README's Benchmarks section.
 *
 *   node eval-suite/benchmark.mjs <git checkout> --name vscode [--runs 3] [--queries 50] [--out <path>.json]
 *
 * It uses the built CLI in `dist/`, so build first. The checkout is only read: it is cloned
 * into a temporary directory, and the edits are made there. The result goes to `--out`, or
 * to `eval-suite/out/benchmark-<name>.json` (ignored by git).
 *
 * Questions go to a real `mast serve` over MCP, so a time is what a client waits, the check
 * for changed files included. Symbols are drawn at even steps from the index, so two runs
 * over one commit ask the same questions. Close other programs: the load average is in the
 * result for a reader to judge by, and nothing here corrects for it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import Database from 'better-sqlite3';

const SUITE = dirname(fileURLToPath(import.meta.url));
const CLI = join(SUITE, '..', 'dist', 'cli', 'index.js');
const EDITS = 10;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { name: { type: 'string' }, runs: { type: 'string', default: '3' }, queries: { type: 'string', default: '50' }, out: { type: 'string' } },
});
if (positionals.length !== 1 || options.name === undefined) {
  process.stderr.write('usage: node eval-suite/benchmark.mjs <git checkout> --name <name> [--runs 3] [--queries 50] [--out <path>.json]\n');
  process.exit(2);
}
const out = resolve(options.out ?? join(SUITE, 'out', `benchmark-${options.name}.json`));

const work = realpathSync(mkdtempSync(join(tmpdir(), 'mast-benchmark-')));
const repo = join(work, 'repo');
const state = join(work, 'state');
const loadAtStart = loadavg()[0];

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
const spread = (times) => {
  const sorted = [...times].sort((a, b) => a - b);
  return { n: sorted.length, median: Math.round(quantile(sorted, 0.5)), p95: Math.round(quantile(sorted, 0.95)), max: Math.round(sorted.at(-1)) };
};
const say = (label, value) => process.stdout.write(`${label.padEnd(26)}${typeof value === 'object' ? JSON.stringify(value) : value}\n`);

/** Runs the CLI under `time`, for the peak memory of the process. */
function index(...flags) {
  const mac = process.platform === 'darwin';
  const from = performance.now();
  const run = spawnSync('/usr/bin/time', [mac ? '-l' : '-v', process.execPath, CLI, 'index', repo, '--state-dir', state, ...flags], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const ms = performance.now() - from;
  if (run.status !== 0) throw new Error(`mast index failed: ${run.stderr.slice(-2000)}`);
  const peak = mac ? Number(/(\d+)\s+maximum resident/.exec(run.stderr)?.[1]) / 2 ** 20 : Number(/Maximum resident set size.*: (\d+)/.exec(run.stderr)?.[1]) / 1024;
  return { ms, peakMb: Math.round(peak) };
}

/** `count` rows at even steps through `rows`. */
const sample = (rows, count) => Array.from({ length: Math.min(count, rows.length) }, (_, i) => rows[Math.floor((i * rows.length) / Math.min(count, rows.length))]);

try {
  execFileSync('git', ['clone', '--quiet', '--shared', resolve(positionals[0]), repo]);
  const commit = execFileSync('git', ['-C', repo, 'log', '-1', '--format=%h %cs'], { encoding: 'utf8' }).trim();

  const full = [];
  for (let run = 0; run < Number(options.runs); run++) {
    rmSync(state, { recursive: true, force: true });
    full.push(index());
  }
  const unchanged = Array.from({ length: 3 }, () => index('--incremental').ms);

  const db = new Database(join(state, 'graph.db'), { readonly: true });
  const count = (table, where = '1') => db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`).get().n;
  const code = db.prepare("SELECT path FROM files WHERE language != 'markdown' ORDER BY path").all().map((f) => f.path);
  const size = {
    code_files: code.length,
    markdown_files: count('files', "language = 'markdown'"),
    code_lines: code.reduce((sum, path) => sum + readFileSync(join(repo, path), 'utf8').split('\n').length - 1, 0),
    chunks: count('chunks'),
    symbols: count('symbols', "kind NOT IN ('export', 'module')"),
    call_links: count('edges', "edge_type = 'POTENTIAL_CALL'"),
    links: count('edges'),
    imports: count('imports'),
    index_mb: Math.round(statSync(join(state, 'graph.db')).size / 2 ** 20),
  };
  const called = db.prepare(`SELECT s.name, f.path FROM symbols s JOIN files f ON f.id = s.file_id
    WHERE s.kind IN ('function', 'method') AND EXISTS (SELECT 1 FROM edges e WHERE e.to_id = s.id AND e.edge_type = 'POTENTIAL_CALL') ORDER BY f.path, s.line`).all();
  const contracts = db.prepare("SELECT s.name, f.path FROM symbols s JOIN files f ON f.id = s.file_id WHERE s.kind = 'interface' ORDER BY f.path, s.line").all();
  db.close();

  const env = { ...process.env, MAST_STATE_DIR: state };
  const started = performance.now();
  const client = new Client({ name: 'mast-benchmark', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'serve'], cwd: repo, env, stderr: 'ignore' }));
  const ask = async (name, args) => {
    const from = performance.now();
    const response = await client.callTool({ name, arguments: args });
    const ms = performance.now() - from;
    if (response.isError === true) throw new Error(`${name}: ${response.content[0].text}`);
    return { ms, body: JSON.parse(response.content[0].text) };
  };
  const words = (name) => name.split('.').at(-1).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  const picked = sample(called, Number(options.queries));
  await ask('mast_search', { query: picked[0].name });
  const firstAnswer = performance.now() - started;

  const questions = {
    'search by name': picked.map((s) => ['mast_search', { query: s.name }]),
    'search by words': picked.map((s) => ['mast_search', { query: words(s.name) }]),
    signature: picked.map((s) => ['mast_signature', { symbol: s.name, file_path: s.path }]),
    callers: picked.map((s) => ['mast_callers', { symbol: s.name, file_path: s.path }]),
    exports: picked.map((s) => ['mast_exports', { file_path: s.path }]),
    implementors: sample(contracts, Number(options.queries)).map((s) => ['mast_implementors', { interface_name: s.name }]),
  };
  const answers = {};
  for (const [label, calls] of Object.entries(questions)) {
    const times = [];
    let returned = 0;
    let whole = 0;
    for (const [tool, args] of calls) {
      const { ms, body } = await ask(tool, args);
      times.push(ms);
      returned += body._stats.tokens_returned;
      whole += body._stats.tokens_full_file_upper_bound;
    }
    answers[label] = { ...spread(times), tokens_returned: returned, tokens_whole_files: whole };
  }

  // One ordinary edit, then a search for what it added: the wait covers noticing the edit.
  const edits = [];
  for (const [i, { path }] of sample(called, EDITS).entries()) {
    appendFileSync(join(repo, path), `\nexport function mastBenchmarkEdit${i}(): number { return ${i}; }\n`);
    const { ms, body } = await ask('mast_search', { query: `mastBenchmarkEdit${i}` });
    edits.push({ ms, found: body.results.some((r) => r.file_path === path), warned: body.unindexed_files !== undefined });
  }
  await client.close();

  const result = {
    check: 'benchmark', name: options.name, commit, ran_at: new Date().toISOString(),
    machine: { cpu: cpus()[0].model, cores: cpus().length, memory_gb: Math.round(totalmem() / 2 ** 30), platform: process.platform, node: process.version, load_at_start: loadAtStart, load_at_end: loadavg()[0] },
    size,
    full_index: { ...spread(full.map((r) => r.ms)), peak_mb: Math.max(...full.map((r) => r.peakMb)) },
    incremental_no_change: spread(unchanged),
    server_first_answer_ms: Math.round(firstAnswer),
    answers,
    after_one_edit: { ...spread(edits.map((e) => e.ms)), found: edits.filter((e) => e.found).length, false_unindexed: edits.filter((e) => e.warned).length },
  };
  for (const [label, value] of Object.entries(result)) {
    if (label === 'answers') for (const [question, row] of Object.entries(value)) say(question, row);
    else say(label, value);
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
