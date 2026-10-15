import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { resolveConfig } from '../../store/config.js';
import { runIndex } from '../index.js';
import { openDatabase } from '../../graph/db.js';
import { measureFreshness } from '../freshness.js';
import { configFor, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';
import { SCENARIOS } from './equivalence-scenarios.js';

// D224: a `files` row whose path has left the walk other than by deletion (an
// exclude added, a dot directory dropped) and that `file_manifest.json` does not
// list. `diffManifest` decides deletion from the manifest, so it never names the
// row; `measureFreshness` decides it from the rows and counts it deleted. The
// index then never reads fresh, and read tools serve the row's symbols.
// Observed on this repository on 2026-10-14: 85 such rows under
// eval-suite/fixtures/resolver-shapes/, `deleted: 85` before and after
// `mast_reindex`.

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** An index holding `fixtures/old.ts`, then that path excluded and dropped from the manifest. */
async function indexWithRowOutsideWalkAndManifest() {
  dir = mkdtempSync(join(tmpdir(), 'mast-out-of-walk-'));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'fixtures'));
  writeFileSync(join(dir, 'src', 'a.ts'), 'export function a(): number { return 1; }\n');
  writeFileSync(join(dir, 'fixtures', 'old.ts'), 'export function old(): number { return 2; }\n');
  await runIndex(resolveConfig({ projectRoot: dir }), { incremental: false });

  const config = resolveConfig({ projectRoot: dir, excludePatterns: ['fixtures/**'] });
  const manifestPath = join(config.resolved_state_dir, 'file_manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, number>;
  delete manifest['fixtures/old.ts'];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return config;
}

async function deletedCountAfter(incremental: boolean): Promise<number> {
  const config = await indexWithRowOutsideWalkAndManifest();

  await runIndex(config, { incremental });

  const db = openDatabase(config.resolved_state_dir);
  try {
    return (await measureFreshness(config, db)).deleted;
  } finally {
    await db.destroy();
  }
}

describe('a files row outside both the walk and the manifest (D224)', () => {
  it('is removed by an incremental run, so the index reads fresh', async () => {
    expect(await deletedCountAfter(true)).toBe(0);
  });

  it('is removed by a full run', async () => {
    expect(await deletedCountAfter(false)).toBe(0);
  });
});

// The orphan purge removes a file the way a deletion does, so it must leave the
// files that held edges into it as a full index would (D081, D084). Every
// scenario whose one round only deletes files is replayed here with the files
// left on disk, excluded by mast.config.json, and dropped from the manifest.
const DELETION_SCENARIOS = SCENARIOS.filter((scenario) =>
  scenario.openDefect === undefined &&
  scenario.rounds.length === 1 &&
  Object.values(scenario.rounds[0] ?? {}).every((content) => content === null));

describe('removing rows outside the walk and the manifest (D224)', () => {
  it.each(DELETION_SCENARIOS)('leaves the graph equal to a full index when $name', async (scenario) => {
    dir = makeProject('out-of-walk');
    const root = dir;
    writeFiles(root, scenario.files);
    await indexFull(root);
    const removed = Object.keys(scenario.rounds[0] ?? {});
    writeFileSync(join(root, 'mast.config.json'), JSON.stringify({ exclude_patterns: removed }));
    const manifestPath = join(configFor(root).resolved_state_dir, 'file_manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as Record<string, number>;
    for (const path of removed) delete manifest[path];
    writeFileSync(manifestPath, JSON.stringify(manifest));

    await indexIncremental(root);

    await expectGraphEqualsFullIndex(root);
  });
});
