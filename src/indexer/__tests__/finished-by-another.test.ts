import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { runIndex } from '../index.js';
import { expectGraphEqualsFullIndex } from './graph-fixture.js';

// `mast serve` started while `mast index` builds the first index: it found no index, waited for
// the lock, and then read every file again over the one that had been finished meanwhile.
describe('a build from scratch when another process finishes the index first', () => {
  let dir: string;
  let config: ResolvedConfig;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mast-finished-by-another-'));
    for (let i = 0; i < 40; i++) {
      const next = `f${String((i + 1) % 40)}`;
      writeFileSync(join(dir, `f${String(i)}.ts`), `import { ${next} } from './${next}.js';\nexport function f${String(i)}(): void { ${next}(); }\n`);
    }
    config = resolveConfig({ projectRoot: dir });
    mkdirSync(config.resolved_state_dir, { recursive: true });
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  /** Runs a build during which another finishes just before batch number `batch`. */
  const overtakenBefore = (batch: number): ReturnType<typeof runIndex> => {
    let batches = 0;
    return runIndex(config, {
      incremental: true,
      betweenBatches: async () => {
        if (batches++ === batch) await runIndex(config, { incremental: false });
      },
    });
  };

  it.each([0, 1, 2])('writes no file again when that happens before batch %i', async (batch) => {
    const result = await overtakenBefore(batch);

    expect(result.filesIndexed).toBe(0);
  });

  it.each([0, 2, 3, 5])('leaves the graph of a full index when that happens before batch %i', async (batch) => {
    await overtakenBefore(batch);

    await expectGraphEqualsFullIndex(dir);
  });
});
