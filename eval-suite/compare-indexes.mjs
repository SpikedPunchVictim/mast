#!/usr/bin/env node
/**
 * Do two indexes hold the same graph?
 *
 *   node eval-suite/compare-indexes.mjs <state dir a> <state dir b> [--show 5] [--ignore file_face]
 *
 * Compares every row an index run writes, by path and name and not by id, as the replay
 * check does. Exit 0 when they are the same, 1 when not. Needs `dist/`, whose schema must be
 * the one both indexes were built with. `--ignore` leaves out one kind of row, for a build
 * that stores that kind in another way on purpose. Use copies: opening an index can write to it.
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { diffDumps, dumpGraph, loadMast } from './replay-check.mjs';
import { needArguments } from './workbench.mjs';

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { show: { type: 'string', default: '5' }, ignore: { type: 'string' } } });
needArguments(positionals, 2, 'node eval-suite/compare-indexes.mjs <state dir a> <state dir b> [--show 5] [--ignore <kind of row>]');

const mast = await loadMast();
const kindOf = (row) => row.split('|', 1)[0];
const rowsOf = async (state) => (await dumpGraph(mast, resolve(state))).lines.filter((row) => kindOf(row) !== options.ignore);
const [a, b] = [await rowsOf(positionals[0]), await rowsOf(positionals[1])];
const { missing: onlyInB, extra: onlyInA } = diffDumps(a, b);
console.log(`${a.length} rows in a, ${b.length} in b`);
for (const [where, rows] of [['a', onlyInA], ['b', onlyInB]]) {
  const kinds = new Map();
  for (const row of rows) kinds.set(kindOf(row), (kinds.get(kindOf(row)) ?? 0) + 1);
  console.log(`only in ${where}: ${rows.length} ${[...kinds].map(([kind, count]) => `${kind} ${count}`).join(', ')}`);
  for (const row of rows.slice(0, Number(options.show))) console.log(`  ${row}`);
}
const same = onlyInA.length + onlyInB.length === 0 && a.length > 0;
console.log(same ? 'SAME' : 'DIFFERENT');
process.exitCode = same ? 0 : 1;
