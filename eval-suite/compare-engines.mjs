#!/usr/bin/env node
/**
 * Do two extraction engines read the same out of every file of a repository?
 *
 *   node eval-suite/compare-engines.mjs <git checkout> <build a> <build b> [--show 3] [--every 1]
 *
 * For a change of parser, of grammar version or of the extractor. An engine is a folder with
 * a built mast in it (`dist/`), `.` for this one: put the other engine behind mast's
 * `LanguageExtractor` on a branch, build that, and compare the two. Every field `extractFile`
 * returns is compared, for every file mast would read, so a field added later is too.
 *
 * It compares files as they are on disk. What an engine makes of a half-written file has to be
 * asked with a checkout that holds some: a parser can agree on every valid file and return
 * nothing for those.
 *
 * `--show` is how many files to print per field, `--every 10` reads a tenth of the files.
 * Exit 0 when nothing differs, 1 when something does. The times are of one thread, in turns.
 */
import { realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { git, needArguments } from './workbench.mjs';

/** JSON with the keys in one order, and with what is in a Map or a Set. */
function textOf(value) {
  return JSON.stringify(value, (_, each) => {
    if (each instanceof Map) return { map: [...each] };
    if (each instanceof Set) return { set: [...each] };
    if (each === null || typeof each !== 'object' || Array.isArray(each)) return each;
    return Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : 1)));
  }) ?? 'undefined';
}

/** The rows of `rows` that are left when each of `others` has taken away one equal to it. */
function without(rows, others) {
  const counts = new Map();
  for (const row of others) counts.set(row, (counts.get(row) ?? 0) + 1);
  return rows.filter((row) => {
    const left = counts.get(row) ?? 0;
    counts.set(row, left - 1);
    return left <= 0;
  });
}

/** What differs between two extraction results, one entry for each field that does. */
export function differencesIn(a, b) {
  const rowsOf = (value) => (value === undefined ? [] : Array.isArray(value) ? value.map(textOf) : [textOf(value)]);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((field) => {
    const [rowsA, rowsB] = [rowsOf(a[field]), rowsOf(b[field])];
    const [onlyInA, onlyInB] = [without(rowsA, rowsB), without(rowsB, rowsA)];
    const reordered = onlyInA.length + onlyInB.length === 0 && rowsA.some((row, i) => row !== rowsB[i]);
    return onlyInA.length + onlyInB.length > 0 || reordered ? [{ field, onlyInA, onlyInB, reordered }] : [];
  });
}

/** The settings a repository without a `mast.config.json` is indexed with. */
const CONTEXT_LINES = 3;
const SPLIT_THRESHOLD = 100;
const HEADING_DEPTH = 2;

async function loadEngine(build) {
  const { extractFile } = await import(pathToFileURL(join(resolve(build), 'dist', 'ast', 'extract.js')).href);
  const engine = { ms: 0, threw: 0 };
  engine.read = (path, root) => {
    const start = performance.now();
    try {
      return extractFile(path, root, CONTEXT_LINES, SPLIT_THRESHOLD, HEADING_DEPTH);
    } catch (error) {
      engine.threw++;
      return { threw: error instanceof Error ? error.message : String(error) };
    } finally {
      engine.ms += performance.now() - start;
    }
  };
  return engine;
}

async function main() {
  const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { show: { type: 'string', default: '3' }, every: { type: 'string', default: '1' } } });
  needArguments(positionals, 3, 'node eval-suite/compare-engines.mjs <git checkout> <build a> <build b> [--show 3] [--every 1]');
  const root = resolve(positionals[0]);
  const [a, b] = [await loadEngine(positionals[1]), await loadEngine(positionals[2])];
  const files = git(root, 'ls-files', '*.ts', '*.tsx', '*.js', '*.jsx', '*.md').split('\n')
    .filter((path) => path !== '' && statSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true)
    .filter((_, i) => i % Number(options.every) === 0);

  const fields = new Map();
  let differing = 0;
  for (const [i, path] of files.entries()) {
    const read = (engine) => engine.read(join(root, path), root);
    // The one that goes second finds the file in the disk cache.
    const second = i % 2 === 0 ? undefined : read(b);
    const first = read(a);
    const differences = differencesIn(first, second ?? read(b));
    if (differences.length > 0) differing++;
    for (const { field, onlyInA, onlyInB, reordered } of differences) {
      const seen = fields.get(field) ?? { files: 0, onlyInA: 0, onlyInB: 0, reordered: 0, examples: [] };
      fields.set(field, seen);
      seen.files++;
      seen.onlyInA += onlyInA.length;
      seen.onlyInB += onlyInB.length;
      if (reordered) seen.reordered++;
      if (seen.examples.length < Number(options.show)) seen.examples.push({ path, a: onlyInA[0], b: onlyInB[0] });
    }
  }

  console.log(`${files.length} files read, ${differing} differ; a took ${Math.round(a.ms)} ms and threw ${a.threw} times, b ${Math.round(b.ms)} ms and ${b.threw}`);
  for (const [field, seen] of [...fields].sort(([, x], [, y]) => y.files - x.files)) {
    console.log(`${field}: ${seen.files} files, ${seen.onlyInA} rows only in a, ${seen.onlyInB} only in b, ${seen.reordered} files in another order only`);
    for (const example of seen.examples) {
      console.log(`  ${example.path}`);
      for (const side of ['a', 'b']) if (example[side] !== undefined) console.log(`    ${side}: ${example[side].slice(0, 300)}`);
    }
  }
  const same = files.length > 0 && differing === 0;
  console.log(same ? 'SAME' : 'DIFFERENT');
  return same ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
