/**
 * Where does a mast process spend its time? Load it into one with `--import`:
 *
 *   node --import ./eval-suite/profile.mjs dist/cli/index.js index <dir> --state-dir <dir>
 *
 * On exit it prints to stderr the time, calls and rows of each SQL statement, slowest first.
 * Send a running server SIGUSR2 to print what was spent since the last signal, so one
 * question can be measured alone. With MAST_CPU_PROFILE=<file.cpuprofile> it also writes a
 * CPU profile of the main thread, for the Performance panel of Chrome's developer tools.
 *
 * SQLite runs on the calling thread, so SQL time is part of the CPU time. Timing every call
 * slows a run: use this to find what to look at, and an unprofiled run to say what it gained.
 */
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { isMainThread } from 'node:worker_threads';
import Database from 'better-sqlite3';

const SHOWN = 20;
const spent = new Map();
let since = performance.now();
let cpu = process.cpuUsage();

const add = (sql, ms, rows) => {
  const entry = spent.get(sql) ?? { ms: 0, calls: 0, rows: 0 };
  spent.set(sql, { ms: entry.ms + ms, calls: entry.calls + 1, rows: entry.rows + rows });
};

function report() {
  const used = process.cpuUsage(cpu);
  const total = [...spent.values()].reduce((sum, entry) => sum + entry.ms, 0);
  const lines = [...spent].sort(([, a], [, b]) => b.ms - a.ms).slice(0, SHOWN)
    .map(([sql, { ms, calls, rows }]) => `${ms.toFixed(1).padStart(9)} ms ${String(calls).padStart(8)} calls ${String(rows).padStart(9)} rows  ${sql.slice(0, 160)}`);
  process.stderr.write(`[profile] ${(performance.now() - since).toFixed(0)} ms elapsed, ${((used.user + used.system) / 1000).toFixed(0)} ms CPU, ${total.toFixed(0)} ms in SQL\n${lines.join('\n')}\n`);
  spent.clear();
  since = performance.now();
  cpu = process.cpuUsage();
}

if (isMainThread) {
  const prepare = Database.prototype.prepare;
  Database.prototype.prepare = function timedPrepare(sql) {
    const statement = prepare.call(this, sql);
    // One entry for a statement however many values its `in (?, ?, …)` lists have.
    const text = String(sql).replace(/\s+/g, ' ').replace(/\((\s*\?,?)+\s*\)/g, '(?…)').replace(/(\(\?…\),? ?)+/g, '(?…) ');
    for (const method of ['run', 'get', 'all']) {
      const original = statement[method];
      statement[method] = function timed(...args) {
        const from = performance.now();
        const result = original.apply(this, args);
        add(text, performance.now() - from, Array.isArray(result) ? result.length : Number(result !== undefined));
        return result;
      };
    }
    return statement;
  };
  process.on('SIGUSR2', report);
  process.on('exit', report);

  const file = process.env.MAST_CPU_PROFILE;
  if (file !== undefined) {
    const session = new Session();
    session.connect();
    session.post('Profiler.enable');
    session.post('Profiler.start');
    // `post` calls back at once on the thread's own session, so this finishes inside `exit`.
    process.on('exit', () => session.post('Profiler.stop', (err, result) => {
      if (err === null) writeFileSync(file, JSON.stringify(result.profile));
      else process.stderr.write(`[profile] no CPU profile: ${err.message}\n`);
    }));
  }
}
