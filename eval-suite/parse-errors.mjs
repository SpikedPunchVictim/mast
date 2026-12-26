#!/usr/bin/env node
/**
 * Which files does mast's parser read as broken, though the compiler accepts them?
 *
 *   node eval-suite/parse-errors.mjs <git checkout> [--show <file>]
 *
 * Around such a spot the tree cannot be trusted, and calls have been lost that way (D340).
 * Run it over a few large repositories before and after changing `tree-sitter` or its
 * grammar: the count should not go up. `--show` prints the spots of one file. It counts what
 * the parser reports and not whether the code is valid, so some of the files are broken.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import Parser from 'tree-sitter';
import grammars from 'tree-sitter-typescript';
import { git, needArguments } from './workbench.mjs';

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { show: { type: 'string' } } });
needArguments(positionals, 1, 'node eval-suite/parse-errors.mjs <git checkout> [--show <file>]');
const root = resolve(positionals[0]);
const IN_TESTS = /\btests?\b|__tests__|fixture|\.(test|spec)\./i;
/** tree-sitter refuses a text longer than its buffer, which is 32 KB unless told. */
const SMALLEST_BUFFER = 32 * 1024;

/** The `ERROR` and missing nodes of a tree, outermost first. */
function* errorsIn(node) {
  if (node.isMissing || node.type === 'ERROR') yield node;
  if (!node.hasError) return;
  for (const child of node.children) yield* errorsIn(child);
}

const files = options.show === undefined
  ? git(root, 'ls-files', '*.ts', '*.tsx', '*.mts', '*.cts').split('\n').filter((path) => path !== '' && !/\.d\.[cm]?ts$/.test(path))
  : [options.show];
const parser = new Parser();
const kinds = new Map();
const broken = [];
for (const path of files) {
  const text = readFileSync(join(root, path), 'utf8');
  parser.setLanguage(path.endsWith('x') ? grammars.tsx : grammars.typescript);
  const errors = [...errorsIn(parser.parse(text, undefined, { bufferSize: Math.max(SMALLEST_BUFFER, text.length * 4) }).rootNode)];
  if (errors.length === 0) continue;
  broken.push(path);
  for (const kind of new Set(errors.map((node) => (node.isMissing ? `missing ${node.type}` : 'ERROR')))) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  if (options.show !== undefined) for (const node of errors) console.log(`line ${node.startPosition.row + 1}: ${node.isMissing ? `missing ${node.type}` : JSON.stringify(node.text.slice(0, 100))}`);
}
console.log(`${broken.length} of ${files.length} files have a parse error, ${broken.filter((path) => !IN_TESTS.test(path)).length} of them outside tests`);
for (const [kind, count] of [...kinds].sort((a, b) => b[1] - a[1])) console.log(`${String(count).padStart(6)} files  ${kind}`);
if (options.show === undefined) for (const path of broken.filter((each) => !IN_TESTS.test(each)).slice(0, 20)) console.log(`  ${path}`);
