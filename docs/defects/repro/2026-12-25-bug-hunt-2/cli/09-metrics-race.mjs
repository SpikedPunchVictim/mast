// Is the CLI's metric row lost because the database closes first? Same call, with and without a pause.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const H = process.env.H;
const { openDatabase } = await import(H + '/build/dist/graph/db.js');
const { recordToolCall } = await import(H + '/build/dist/telemetry/metrics.js');
for (const wait of [0, 200]) {
  const d = mkdtempSync(join(process.env.TMPDIR, 's9-')); writeFileSync(join(d, 'a.ts'), 'export const a = 1\n');
  execFileSync(process.execPath, [H + '/build/dist/cli/index.js', 'index', d]);
  const db = openDatabase(join(d, '.mast'));
  let error = 'none';
  void recordToolCall(db, { toolName: 'mast_search', tokensReturned: 1, tokensFullFileBound: 2, durationMs: 1, sessionId: 's', status: 'ok' }).catch((e) => { error = String(e); });
  if (wait) await new Promise((r) => setTimeout(r, wait));
  await db.destroy(); await new Promise((r) => setTimeout(r, 100));
  console.log('pause', wait, 'rows', execFileSync('sqlite3', [join(d, '.mast/graph.db'), 'select (select count(*) from metrics), (select count(*) from metrics_daily)']).toString().trim(), 'error:', error);
}
