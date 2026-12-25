import { rmSync } from 'node:fs';
import { afterEach, beforeEach, it } from 'vitest';
import { openDatabase } from '../../graph/db.js';
import { checkAndRefreshIfStale } from '../../mcp/staleness.js';
import { resolveWaitingFiles } from '../waiting-files.js';
import { configFor, editFile, expectGraphEqualsFullIndex, indexFull, indexIncremental, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// A file that uses a changed one is linked again from its text on disk. When
// that is not the text in the index, and the old text then comes back, the file
// looks unchanged while its links are those of the other text (D342).
// ---------------------------------------------------------------------------

const TARGET = 'export class Two { alpha(): number { return 1; } }\n';
const CALLER = `import { Two } from './m.js';\nexport function first(two: Two): void { two.alpha(); }\n`;

let dir: string;

beforeEach(async () => {
  dir = makeProject('linked-from-other-text');
  writeFiles(dir, { 'src/m.ts': TARGET, 'src/first.ts': CALLER });
  await indexFull(dir);
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** Refreshes the target alone, as a question about it does. */
async function refreshTarget(edgeRepairBudgetMs: number, then: 'finish' | 'leave'): Promise<void> {
  const config = configFor(dir);
  const db = openDatabase(config.resolved_state_dir);
  try {
    await checkAndRefreshIfStale(db, config, 'src/m.ts', 0, undefined, { edgeRepairBudgetMs });
    if (then === 'finish') await resolveWaitingFiles(db, config, { budgetMs: undefined });
  } finally {
    await db.destroy();
  }
}

it.each([
  { by: 'the question itself', budget: 60_000, then: 'leave' as const },
  { by: 'the background finisher', budget: 0, then: 'finish' as const },
])('has its links back once its old text is, when $by linked it from another', async ({ budget, then }) => {
  editFile(dir, 'src/first.ts', '');
  editFile(dir, 'src/m.ts', TARGET.replace('): number', '): string'));
  await refreshTarget(budget, then);

  editFile(dir, 'src/first.ts', CALLER);
  await indexIncremental(dir);

  await expectGraphEqualsFullIndex(dir);
});
