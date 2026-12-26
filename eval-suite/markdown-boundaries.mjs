#!/usr/bin/env node
/**
 * Markdown boundaries — do the built chunker's heading chunks start on the lines a
 * separate reading of the file says they should?
 *
 * S51 of `adr/proposals/checker-widening/spikes/s51-markdown-boundaries/diverge.mjs`
 * reduced to a check. The reference reading is `markdown-boundaries-lib.mjs`, which
 * imports nothing from the chunker. The heading line is the one rule it must not borrow
 * from it: it read the chunker's own regex until 2026-10-15, so the two agreed line for
 * line on every file of nine corpora and a heading the chunker read wrongly could not
 * show at all (D230). Rules: `MAST_SPEC.md` section 10.1.
 *
 * Not part of `pnpm gate`. Run it after a change to the Markdown chunker, from the
 * repository root, on the trees you care about:
 *
 *   node eval-suite/markdown-boundaries.mjs <root> [<root>...]
 *   node eval-suite/markdown-boundaries.mjs --strict <root>
 *   node eval-suite/markdown-boundaries.mjs --out <path>.json <root>
 *
 * Walks every `.md` file under each root, outside `node_modules` and `.git` (symbolic
 * links are not followed), and compares the start lines of the chunks whose symbol name
 * holds " > " (heading chunks at depth 2) with the reference reading. Roots are only read.
 *
 * `--strict` also lists, as information only and without changing the exit code, the
 * files where strict CommonMark would read differently from the chunker, that is, where
 * one of the chunker's two departures decides the outcome: an unclosed fence opener is
 * text rather than running to the end of the file, and a `#` line inside an HTML comment
 * is a heading, no HTML block being modelled. Neither turned up in the nine corpora this
 * was last run over (5,505 files, 2026-10-15), so a count here is worth reading.
 *
 * Writes the result to `--out`, or to `eval-suite/out/markdown-boundaries.json` (ignored
 * by git) without it. It refuses a path inside `eval/results/`, which holds published
 * results. Exit 0 when no file differs, 1 when one does, 2 on a usage error.
 *
 * It uses the built chunker in `dist/ast/extractors/markdown.js`, so build first.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { referenceHeadingLines } from './markdown-boundaries-lib.mjs';

const SUITE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SUITE_DIR, '..');
const PUBLISHED_DIR = join(REPO_ROOT, 'eval', 'results');
const CHUNKER = join(REPO_ROOT, 'dist', 'ast', 'extractors', 'markdown.js');
const DEPTH = 2;
const SKIPPED_DIRS = new Set(['node_modules', '.git']);

/** Thrown for a command line the script cannot act on. */
export class UsageError extends Error {}

/** Reads the command line: `{ roots, strict, out }`. */
export function parseArgs(argv) {
  const args = { roots: [], strict: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--strict') args.strict = true;
    else if (arg === '--out') {
      const value = argv[++i];
      if (value === undefined) throw new UsageError('--out needs a path');
      args.out = value;
    } else if (arg.startsWith('--')) throw new UsageError(`unknown flag ${arg}`);
    else args.roots.push(arg);
  }
  if (args.roots.length === 0) throw new UsageError('give at least one root to walk');
  return args;
}

/** Where the result goes. Refuses a path inside `eval/results/`. */
export function outPathOf({ out, cwd }) {
  const path = out === null ? join(SUITE_DIR, 'out', 'markdown-boundaries.json') : resolve(cwd, out);
  const fromPublished = relative(PUBLISHED_DIR, path);
  if (fromPublished !== '..' && !fromPublished.startsWith(`..${sep}`)) {
    throw new UsageError(`${path} is inside eval/results, which holds published results; write somewhere else`);
  }
  return path;
}

function markdownFilesUnder(root) {
  const found = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) visit(join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.md')) found.push(join(dir, entry.name));
    }
  };
  visit(root);
  return found.sort();
}

/**
 * Compares `builtLinesOf(source)` with the reference reading for every `.md` file under
 * `root`. `differ` holds the files where they disagree. With `strict`, `strictOnly` holds
 * the files where they agree but strict CommonMark would read differently.
 */
export function checkRoot(root, builtLinesOf, { depth, strict = false }) {
  const files = markdownFilesUnder(root);
  const differ = [];
  const strictOnly = [];
  for (const path of files) {
    const source = readFileSync(path, 'utf8');
    const built = builtLinesOf(source);
    const reference = referenceHeadingLines(source, depth);
    const file = relative(root, path);
    if (built.join() !== reference.join()) differ.push({ file, built, reference });
    else if (strict) {
      const strictReading = referenceHeadingLines(source, depth, { strict: true });
      if (built.join() !== strictReading.join()) strictOnly.push({ file, built, reference: strictReading });
    }
  }
  return { root, files: files.length, differ, strictOnly };
}

async function loadChunker() {
  if (!existsSync(CHUNKER)) throw new UsageError(`${CHUNKER} does not exist: build first (pnpm build)`);
  const { MarkdownExtractor } = await import(pathToFileURL(CHUNKER).href);
  const options = { chunkSplitThreshold: 1e9, markdownHeadingDepth: DEPTH };
  return (source) =>
    new MarkdownExtractor()
      .extract(source, 'x.md', 0, options)
      .chunks.filter((c) => (c.symbol_name ?? c.symbolName).includes(' > '))
      .map((c) => c.start_line ?? c.startLine);
}

function describeDifference(d) {
  return `    ${d.file}  built ${d.built.length} lines, reference ${d.reference.length}`;
}

/**
 * The exit code for a set of roots: 1 when any two readings differ, and 1 when a root held
 * no Markdown at all — a root the check read nothing from is not a root it agreed about,
 * and `0 md files, 0 differ` exit 0 made the two the same thing (D232).
 */
export function exitCodeFor(results) {
  return results.some((r) => r.differ.length > 0 || r.files === 0) ? 1 : 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outPath = outPathOf({ out: args.out, cwd: process.cwd() });
  for (const root of args.roots) {
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new UsageError(`${root} is not a directory`);
  }
  const builtLinesOf = await loadChunker();
  const results = args.roots.map((root) => checkRoot(resolve(root), builtLinesOf, { depth: DEPTH, strict: args.strict }));
  for (const r of results) {
    console.log(`${r.root}: ${r.files} md files, ${r.differ.length} differ`);
    if (r.files === 0) console.log('    no Markdown file under this root, so this root was not checked');
    for (const d of r.differ) console.log(describeDifference(d));
    if (args.strict) {
      console.log(`  strict CommonMark would differ (information only): ${r.strictOnly.length}`);
      for (const d of r.strictOnly) console.log(describeDifference(d));
    }
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify({ depth: DEPTH, strict: args.strict, results }, null, 1) + '\n');
  console.log(`written: ${outPath}`);
  return exitCodeFor(results);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main();
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(err.message);
    process.exitCode = 2;
  }
}
