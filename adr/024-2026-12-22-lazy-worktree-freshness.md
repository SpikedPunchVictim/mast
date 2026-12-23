# ADR 024 — Many worktrees, no watchers: one server, freshness at query time

**Status:** accepted 2026-12-22, by the user, with the four choices under "Settled for 1.0.0".
Targets release 1.0.0.

**Date:** opened 2026-12-22. Work is tracked in `proposals/lazy-worktree-freshness/TASKS.md`; the
instruments are listed in `proposals/lazy-worktree-freshness/EVAL.md`.

## Context

The user runs 20 or more git worktrees at once and file watchers bog the machine down. Three
decisions already on record bear on it:

- **ADR 022**: a linked worktree gets its own index and no watcher. It left two things open: a
  subagent in a worktree uses its parent session's server, which serves the main checkout; and
  seeding a worktree's index from a copy, which needed a content-hash skip to pay.
- **ADR 023**: the watcher watches directories, one handle per tree (0.6.0).
- **ADR 021**: one shared daemon per repository was rejected for 0.5.0. What is proposed here is
  one server process answering for several worktrees, each with its own index and its own lease.

The user's brief proposed a git-blob store shared by all worktrees, `git status` at query time, an
in-memory overlay per worktree with an LRU, and a `root` parameter on the tools. An addendum asked
for content hashes rather than mtime and size alone.

## Measured (2026-12-22)

From `spikes/s01-git-cost-and-seed/`, one machine, worktree 50 commits behind:

| | nest | n8n | vscode |
|---|---|---|---|
| Files indexed | 1,334 | 13,985 | 11,786 |
| mast's own walk and stat | 13 ms | 155 ms | 129 ms |
| `git status -uall` | 100 ms | 394 ms | 189 ms |
| Clone the main index and restamp | 0.24 s | 0.88 s | 2.0 s |
| Catch up (indexed / re-resolved files) | 2.3 s (38 / 78) | 61 s (251 / 1,964) | 471 s (108 / 2,992) |
| Full index, two running at once | 7.7 s | 163 s | 776 s |
| Index one edit | 74 ms | 1.4 s | 3.4 s |
| Seeded graph against a full one | identical | identical | 2 lines each way, D324 |

- `core.fsmonitor true` starts one daemon per checkout: four checkouts, four daemons (n8n). It
  brings back what this removes.
- In the n8n catch-up (65 s profiled), 50.5 s is edge work, about 26 s of it parsing 1,964
  **unchanged** files again to resolve their calls.
- `git status --untracked-files=normal` reports a new directory as one entry, without its files.

## Decided

1. **Persistent watchers are not how many worktrees stay fresh** (the goal, by the user).
2. **`.gitignore` is a supported option, off by default** (by the user). mast keeps walking what
   `exclude_patterns` allows; D068 and the 0.6.0 tracker's DC-2 are answered by this.
3. **The work ships in 1.0.0**, on `release/1.0.0` (by the user).

## Design

1. **One server for every worktree of a repository**, through an optional `root` on the tools. A
   root whose git common directory is another repository's is refused.
2. **No watcher in a git repository by default**, once catch-up is fast enough. A query first walks and stats the root it asks
   about; calls that arrive together share one walk. An idle worktree costs nothing.
3. **One ordinary index per worktree, seeded from the main checkout's**: clone it, restamp the
   files git says are unchanged, index the rest. No overlay and no LRU.
4. **A parse cache shared by all worktrees, keyed by content hash** (from the brief). It is what
   removes the repeated parsing above; the hash is git's blob SHA-1.
5. **Compare content when stat is in doubt** (from the addendum): hash when size, mtime or ctime
   differs, or when a file changed too close to the time it was indexed.
6. **Catch-up is made faster first**, because without a watcher the next query waits for it.

## Not taken from the brief, and why

- **`git status` as the freshness check**: slower than mast's walk on all three repositories, and
  it does not work outside git.
- **`core.fsmonitor` as a recommendation**: it is a watcher per worktree.
- **Overlays with an LRU**: an index per worktree gives the same isolation without a second
  storage model. Held in reserve if disk use (1.3 GB for vscode, before clone sharing) hurts.

## Settled for 1.0.0

After 1.0.0 each of these needs a major version to change. All four approved by the user:

1. **The schema gains a content hash**, at the cost of one index rebuild on upgrade.
2. **The tool parameter is `root`**; a path in another repository is refused.
3. **`mast serve` stops watching by default in git repositories, but only once catch-up is fast
   enough.** On n8n, both of: a query after one edited file waits under 1 s; a worktree 50 commits
   behind catches up in under 10 s, and only on its first query. Limits approved by the user the
   same day.
4. **The `.gitignore` option is `respect_gitignore`**, default `false`.

## Not measured

20 worktrees served by one process; the parse cache; ctime as a signal; Linux.
