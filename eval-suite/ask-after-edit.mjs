#!/usr/bin/env node
/**
 * How long does "who calls this?" take straight after an edit, and is the answer complete?
 *
 *   node eval-suite/ask-after-edit.mjs <git checkout> <file> <from> <to> <symbol>...
 *        [--build <folder with dist/>] [--state <index to start from>]
 *
 * In a clone, `from` becomes `to` in the file, then a running server is asked at once who
 * calls each symbol. After that the edit is undone and it is asked again. An answer may be
 * incomplete if it says so (`pending_edge_repairs`). Exit 1 when one is incomplete and does
 * not: fewer callers than the same question finds once nothing waits.
 *
 * Ask about symbols the edit leaves as they are, and for a method write `Class.method`. A
 * full index is built first, which on a large repository takes minutes; `--state` copies one.
 */
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { THIS_BUILD, cloneTo, inScratch, memoryMbOf, needArguments, pause, timedIndex, withServer } from './workbench.mjs';

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { build: { type: 'string', default: THIS_BUILD }, state: { type: 'string' } } });
needArguments(positionals, 5, 'node eval-suite/ask-after-edit.mjs <git checkout> <file> <from> <to> <symbol>... [--build <dir>] [--state <dir>]');
const [checkout, file, from, to, ...symbols] = positionals;
const SETTLE_TRIES = 60;

await inScratch('ask-after-edit', async (folder) => {
  const repo = cloneTo(join(folder, 'repo'), checkout);
  const state = join(folder, 'state');
  const at = join(repo, file);
  const before = readFileSync(at, 'utf8');
  if (before.split(from).length !== 2) throw new Error(`"${from}" is not in ${file} exactly once`);
  if (options.state === undefined) timedIndex({ build: options.build, repo, state });
  else cpSync(resolve(options.state), state, { recursive: true });

  await withServer({ build: options.build, repo, state }, async ({ ask, pid }) => {
    const callersOf = async (symbol) => {
      const { ms, failed, text, body } = await ask('mast_callers', { symbol, file_path: file });
      if (failed) throw new Error(text);
      return { ms, found: body.summary.verified_count, waiting: body.pending_edge_repairs ?? 0, naming: body.pending_edge_repairs_naming_symbol };
    };
    const settled = async (symbol) => {
      for (let tries = 0; tries < SETTLE_TRIES; tries++) {
        const answer = await callersOf(symbol);
        if (answer.waiting === 0) return answer;
        await pause(1000);
      }
      throw new Error(`${symbol}: files still wait to be linked after ${SETTLE_TRIES} tries`);
    };
    for (const symbol of symbols) {
      // Nothing can be missing from an answer of none. A constant has no callers of its own either (D341).
      if ((await settled(symbol)).found === 0) throw new Error(`${symbol} has no callers in the index, so it shows nothing`);
    }

    let silentlyShort = 0;
    for (const [when, text] of [['edited', before.replace(from, () => to)], ['undone', before]]) {
      writeFileSync(at, text);
      const first = [];
      for (const symbol of symbols) first.push([symbol, await callersOf(symbol)]);
      for (const [symbol, answer] of first) {
        const all = (await settled(symbol)).found;
        const silent = answer.found !== all && answer.waiting === 0;
        if (silent) silentlyShort++;
        console.log(`${when}  ${String(answer.ms).padStart(6)} ms  ${symbol}: ${answer.found} of ${all} callers${answer.waiting > 0 ? `, says ${answer.waiting} files wait` : ''}${silent ? '  WRONG, AND DOES NOT SAY SO' : ''}`);
      }
    }
    console.log(`server memory ${memoryMbOf(pid)} MB`);
    process.exitCode = silentlyShort === 0 ? 0 : 1;
  });
});
