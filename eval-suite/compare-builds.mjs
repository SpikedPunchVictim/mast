#!/usr/bin/env node
/**
 * Is one build of mast faster than another at a full index, and does it build the same graph?
 *
 *   node eval-suite/compare-builds.mjs <git checkout> <build a> <build b> [--rounds 2] [--ignore file_face]
 *
 * A build is a folder with `dist/` in it: `git worktree add` the older commit and build it.
 * The builds take turns, a b b a, and never run at once. Side by side they slow each other,
 * and in the order a a b b a machine growing busier favours one. Above a load of about 10,
 * go by the CPU time. Exit 1 when the graphs differ; for `--ignore` see
 * `compare-indexes.mjs`.
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cloneTo, inScratch, needArguments, timedIndex } from './workbench.mjs';

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { rounds: { type: 'string', default: '2' }, ignore: { type: 'string' } } });
needArguments(positionals, 3, 'node eval-suite/compare-builds.mjs <git checkout> <build a> <build b> [--rounds 2] [--ignore <kind of row>]');
const [checkout, a, b] = positionals;

await inScratch('compare-builds', async (folder) => {
  const repo = cloneTo(join(folder, 'repo'), checkout);
  const builds = { a, b };
  for (let round = 0; round < Number(options.rounds); round++) {
    for (const name of round % 2 === 0 ? ['a', 'b'] : ['b', 'a']) {
      const state = join(folder, name);
      rmSync(state, { recursive: true, force: true });
      const { ms, cpuMs, peakMb } = timedIndex({ build: builds[name], repo, state });
      console.log(`${name}  ${(ms / 1000).toFixed(1)} s  cpu ${(cpuMs / 1000).toFixed(1)} s  peak ${peakMb} MB  load ${loadavg()[0].toFixed(1)}`);
    }
  }
  const compare = join(dirname(fileURLToPath(import.meta.url)), 'compare-indexes.mjs');
  process.exitCode = spawnSync(process.execPath, [compare, join(folder, 'a'), join(folder, 'b'), ...(options.ignore === undefined ? [] : ['--ignore', options.ignore])], { stdio: 'inherit' }).status;
});
