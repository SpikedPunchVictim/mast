// usage: ask-commits.mjs <mast checkout> <build> <clone> <empty folder> <commits>
// Checks out each of the last <commits> in turn under a running server, and asks at once who calls the
// most called symbol of the files that commit changed. Compares that answer with the one given when nothing waits.
import { join, resolve } from 'node:path'; import { createRequire } from 'node:module';
const [mast, build, clone, folder, count] = process.argv.slice(2);
const { withServer, timedIndex, git, pause } = await import(resolve(mast, 'eval-suite/workbench.mjs'));
const Sqlite = createRequire(resolve(mast, 'package.json'))('better-sqlite3');
const head = git(clone, 'rev-parse', 'HEAD');
const commits = git(clone, 'rev-list', '--first-parent', '--reverse', `${head}~${count}..${head}`).split('\n');
const state = join(folder, 'state');
try {
  git(clone, 'checkout', '-q', '--detach', `${head}~${count}`);
  timedIndex({ build, repo: clone, state });
  const db = new Sqlite(join(state, 'graph.db'), { readonly: true });
  const most = db.prepare(`SELECT s.name, count(*) n FROM symbols s JOIN files f ON f.id = s.file_id JOIN edges e ON e.to_id = s.id JOIN symbols c ON c.id = e.from_id
    WHERE f.path = ? AND e.edge_type = 'POTENTIAL_CALL' AND c.file_id != s.file_id GROUP BY s.id ORDER BY n DESC, s.name LIMIT 1`);
  await withServer({ build, repo: clone, state }, async (server) => {
    const ask = async (symbol, file_path) => {
      const { ms, body: b = {} } = await server.ask('mast_callers', file_path === undefined ? { symbol } : { symbol, file_path });
      return { ms, callers: (b.verified_callers ?? []).map((c) => `${c.file_path}:${c.line}`).sort().join(), waiting: b.pending_edge_repairs ?? 0, naming: b.pending_edge_repairs_naming_symbol ?? 0 };
    };
    await ask('x', undefined);
    const rows = [];
    for (const commit of commits) {
      const files = git(clone, 'diff', '--name-only', 'HEAD', commit).split('\n').filter((p) => /\.tsx?$/.test(p) && !p.endsWith('.d.ts'));
      const best = files.map((path) => ({ path, ...most.get(path) })).filter((x) => x.name).sort((a, b) => b.n - a.n || (a.path < b.path ? -1 : 1))[0];
      git(clone, 'checkout', '-q', '--detach', commit);
      if (best === undefined) { await ask('x', undefined); continue; }
      const first = await ask(best.name, best.path); let settled = first;
      for (let i = 0; settled.waiting > 0 && i < 240; i++) { await pause(500); settled = await ask(best.name, best.path); }
      rows.push({ ms: first.ms, waiting: first.waiting });
      console.log(commit.slice(0, 9), `files ${files.length}`, `${first.ms} ms`, `waiting ${first.waiting} naming ${first.naming}`, first.callers === settled.callers ? 'same' : 'DIFFERS', best.name, best.n);
    }
    const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
    console.log('asked', rows.length, 'median', ms[ms.length >> 1], 'max', ms.at(-1), 'ms; left waiting in', rows.filter((r) => r.waiting > 0).length);
  });
  db.close();
} finally { git(clone, 'checkout', '-q', '--detach', head); }
