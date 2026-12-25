#!/usr/bin/env node
/**
 * Does one `mast serve` answer for many git worktrees, without watching files and without
 * mixing them up? The acceptance check of ADR 024.
 *
 *   node eval-suite/worktrees.mjs <git checkout> [--count 20] [--back 20] [--build <folder with dist/>]
 *
 * In a clone, adds `--count` worktrees at `--back` commits before HEAD and asks one server
 * about each through `root`. It fails (exit 1) when
 *   - a function added to one worktree is not found there at the next question, or is found
 *     in its neighbour,
 *   - the server holds a file watcher, a question fails, or the log has SQLITE_BUSY,
 *   - a directory outside the repository is answered for.
 * Times and memory are printed and do not fail it.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { THIS_BUILD, cloneTo, git, inScratch, memoryMbOf, needArguments, pause, timedIndex, withServer } from './workbench.mjs';

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { count: { type: 'string', default: '20' }, back: { type: 'string', default: '20' }, build: { type: 'string', default: THIS_BUILD } } });
needArguments(positionals, 1, 'node eval-suite/worktrees.mjs <git checkout> [--count 20] [--back 20] [--build <dir>]');

/** Watch handles the process holds: FSEvents on macOS, inotify on Linux. */
function watchersOf(pid) {
  if (process.platform === 'linux') {
    const fds = `/proc/${pid}/fd`;
    return readdirSync(fds).filter((fd) => { try { return readlinkSync(join(fds, fd)).includes('inotify'); } catch { return false; } }).length;
  }
  return execFileSync('/usr/sbin/lsof', ['-p', String(pid)], { encoding: 'utf8' }).split('\n').filter((line) => /fsevents/i.test(line)).length;
}
const spread = (times) => { const sorted = [...times].sort((a, b) => a - b); return `median ${sorted[sorted.length >> 1]} ms, slowest ${sorted.at(-1)} ms`; };

await inScratch('worktrees', async (folder) => {
  const repo = cloneTo(join(folder, 'repo'), positionals[0]);
  const trees = Array.from({ length: Number(options.count) }, (_, i) => join(folder, `t${i}`));
  timedIndex({ build: options.build, repo, state: join(repo, '.mast') });
  for (const tree of trees) git(repo, 'worktree', 'add', '--quiet', '--detach', tree, `HEAD~${options.back}`);
  const file = git(trees[0], 'ls-files', '*.ts').split('\n').find((path) => !path.endsWith('.d.ts') && !/test|fixture/.test(path));
  if (file === undefined) throw new Error('the checkout has no TypeScript file to edit');

  await withServer({ build: options.build, repo }, async ({ ask, pid, log }) => {
    const failures = [];
    const search = async (root, query) => {
      const answer = await ask('mast_search', { query, root });
      if (answer.failed) failures.push(`${root}: ${answer.text.slice(0, 200)}`);
      return answer;
    };
    const nameIn = (i) => `onlyInWorktree${i}Zq`;
    const first = [];
    for (const tree of trees) first.push((await search(tree, 'config')).ms);
    console.log(`first question in each worktree    ${spread(first)}`);
    const again = [];
    for (const tree of trees) again.push((await search(tree, 'config')).ms);
    console.log(`the same again, nothing changed    ${spread(again)}`);

    const edited = [];
    for (const [i, tree] of trees.entries()) {
      appendFileSync(join(tree, file), `\nexport function ${nameIn(i)}(): void {}\n`);
      const own = await search(tree, nameIn(i));
      edited.push(own.ms);
      if (!own.text.includes(`function ${nameIn(i)}`)) failures.push(`worktree ${i} does not see its own edit`);
      if (trees.length < 2) continue;
      const other = await search(trees[(i + 1) % trees.length], nameIn(i));
      if (other.text.includes(`function ${nameIn(i)}`)) failures.push(`worktree ${i}'s edit is seen in another`);
    }
    console.log(`straight after an edit in it       ${spread(edited)}`);

    const from = performance.now();
    await Promise.all(trees.map((tree) => search(tree, 'config')));
    console.log(`all ${trees.length} at once                      ${Math.round(performance.now() - from)} ms`);
    if (!(await ask('mast_status', { root: '/' })).failed) failures.push('a directory outside the repository was answered for');

    await pause(3000);
    const watchers = watchersOf(pid);
    if (watchers > 0) failures.push(`${watchers} file watchers are open`);
    if (log().includes('SQLITE_BUSY')) failures.push('SQLITE_BUSY is in the server log');
    console.log(`server memory ${memoryMbOf(pid)} MB, file watchers ${watchers}`);
    for (const failure of failures) console.log(`FAIL  ${failure}`);
    console.log(failures.length === 0 ? 'PASS' : `FAIL: ${failures.length}`);
    process.exitCode = failures.length === 0 ? 0 : 1;
  });
});
