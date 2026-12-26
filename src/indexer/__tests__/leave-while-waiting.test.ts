import { mkdirSync, rmSync } from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { runIndex, stopWaitingForOtherRuns } from '../index.js';
import { makeProject, writeFiles } from './graph-fixture.js';

// A file of its own: a process that has stopped waiting never waits again.

let dir: string;
let config: ResolvedConfig;
beforeEach(() => {
  dir = makeProject('leave-waiting');
  writeFiles(dir, { 'a.ts': 'export const a = 1;\n' });
  config = resolveConfig({ projectRoot: dir });
  mkdirSync(config.resolved_state_dir, { recursive: true });
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

// A server whose client has left waits for its own run to end. That run may be waiting for
// another process, which can take minutes.
it('gives up a run that is waiting for another, and lets the other finish', async () => {
  let waiting: Promise<string> | undefined;
  const first = await runIndex(config, {
    incremental: false,
    betweenBatches: async () => {
      if (waiting !== undefined) return;
      waiting = runIndex(config, { incremental: true }).then(() => 'ran', () => 'gave up');
      stopWaitingForOtherRuns();
      await waiting;
    },
  });

  expect(await waiting).toBe('gave up');
  expect(first.filesIndexed).toBe(1);
}, 5_000);
