#!/usr/bin/env node
/**
 * Would the tests notice if this rule were broken? Breaks the code on purpose, one way at a
 * time, and runs the tests that are meant to pin it.
 *
 *   node eval-suite/mutants.mjs eval-suite/mutations/changed-member.json
 *
 * The file names the tests and the breaks:
 *   { "tests": ["src/…test.ts"], "mutants": [{ "name", "file", "from", "to" }] }
 * `from` must be in the file exactly once. The tests first run on the code as it is, and
 * must pass. Every run is in a copy, two at a time; the working tree is only read.
 *
 * Exit 1 when a mutant survives, or when the tests could not run on it, which shows nothing.
 * A survivor means a missing test, or a second rule that covers the same case: find out which.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { THIS_BUILD, inScratch, needArguments } from './workbench.mjs';

const AT_ONCE = 2;
const COPIED = ['src', 'package.json', 'tsconfig.json', 'vitest.config.ts'];

/** `text` with `from` replaced, which must be there exactly once. */
export function mutate(text, { name, file, from, to }) {
  const found = text.split(from).length - 1;
  if (found !== 1) throw new Error(`mutant "${name}": its text is in ${file} ${found} times, not once`);
  return text.replace(from, () => to);
}

/** What a run shows: `report` is vitest's JSON, or undefined when it wrote none. */
export function verdictOf(report) {
  if (report === undefined || report.numTotalTests === 0) return 'did not run';
  return report.numFailedTests > 0 ? 'caught' : 'survived';
}

async function runTests(root, tests) {
  const out = join(root, 'report.json');
  await new Promise((done) => {
    spawn(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--reporter=json', `--outputFile=${out}`, ...tests], { cwd: root, stdio: 'ignore' }).on('close', done);
  });
  try {
    return JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return undefined;
  }
}

async function main(path) {
  const { tests, mutants } = JSON.parse(readFileSync(path, 'utf8'));
  return await inScratch('mutants', async (folder) => {
    const run = async (mutant, i) => {
      const root = join(folder, String(i));
      mkdirSync(root);
      for (const name of COPIED) cpSync(join(THIS_BUILD, name), join(root, name), { recursive: true });
      symlinkSync(realpathSync(join(THIS_BUILD, 'node_modules')), join(root, 'node_modules'));
      if (mutant !== undefined) {
        const file = join(root, mutant.file);
        writeFileSync(file, mutate(readFileSync(file, 'utf8'), mutant));
      }
      return await runTests(root, tests);
    };
    const unbroken = verdictOf(await run(undefined, 'unbroken'));
    if (unbroken !== 'survived') {
      console.log(`the tests do not pass on the code as it is (${unbroken}), so they can show nothing`);
      return 1;
    }
    const waiting = [...mutants.entries()];
    let bad = 0;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        const [i, mutant] = next;
        const report = await run(mutant, i);
        const verdict = verdictOf(report);
        if (verdict !== 'caught') bad++;
        console.log(`${verdict.padEnd(12)} ${mutant.name}${verdict === 'caught' ? ` (${report.numFailedTests} of ${report.numTotalTests} tests fail)` : ''}`);
      }
    }));
    return bad === 0 ? 0 : 1;
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  needArguments(process.argv.slice(2), 1, 'node eval-suite/mutants.mjs <mutations>.json');
  process.exitCode = await main(resolve(process.argv[2]));
}
