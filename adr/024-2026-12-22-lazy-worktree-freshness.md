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
   files whose content is the one indexed, index the rest. Content is compared by blob hash: git's
   own for the files it finds unmodified, else computed from the file. No overlay and no LRU.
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

## Amended 2026-12-22, approved by the user

**Extract in worker threads, and leave the parse cache (item 4) in reserve.** Extraction is a function
of one file, so files can be extracted side by side. With four threads it took about a third of the
time on n8n and two fifths on vscode, and every result was equal (`spikes/s06-changed-files/`).

| | Worker threads | Parse cache |
|---|---|---|
| Changed files, which every first query waits for | faster | no help: their content is new |
| A full index | extraction faster | no help the first time |
| Unchanged files resolved again | 16.7 s to 5.5 s on n8n | parse avoided; reading the cache back is not measured |
| The server while it indexes | extraction leaves its event loop free | no change |
| New state on disk | none | a store to version, share between processes and prune |
| Cost | total CPU up by about 1.4 times in a shorter burst; memory per thread | disk |

At most four threads for the whole server, not per worktree, or 20 worktrees would
bring back the load this decision exists to remove. A single edited file stays on the main thread.

Built the same day. Catching up in full went from 46.9 s to 23.7 s on n8n, with an identical graph
(T-5b).

## Amended 2026-12-23, approved by the user

**Prepare worktrees before anyone asks.** `mast serve --no-watch` in the main checkout indexes the
worktrees git has touched in the last three days, one at a time, pausing while a question is under
way. On n8n a first question 50 commits back took about 1 s, where it was refused after 10 s
(T-17, `spikes/s10-prepared-worktrees/`). The cost is about 30 s of CPU per n8n worktree, once, and
its index on disk. Not taken: re-writing only the changed parts of a file, a change to the write
path whose gain is not measured. A question asked before the preparation gets to its worktree can
still be refused.

## Amended 2026-12-23, approved by the user: watching is off by default

In a git repository `mast serve` with no flag opens no watcher and refreshes at each question. Item 3
of "Settled for 1.0.0" set two limits on n8n. After one edit, 19 of 20 answers came in under 1 s, the
slowest in 1.2 s. A first question 50 commits back is answered in about 1 s once the worktree is
prepared, and can still be refused after 10 s before that. The user accepted that remainder: a refusal
asks the agent to try again and is not a wrong answer.

- `--watch` brings the watcher back, in the main checkout only. A linked worktree never has one.
- Outside git there is a watcher as before.
- `--no-startup-reindex` alone skips the startup run and still refreshes at each question. Only
  together with `--no-watch` is the index served as it is.

Three real servers (no flag in a repository, `--watch` in it, no flag outside git) reported `lazy`,
`watch` and `watch`; only the last two had an FSEvents thread, and all three found a new file on the
next call, the watching ones after 2.5 s.

## Not measured

The parse cache; ctime as a signal; Linux.

## Amended 2026-12-24, approved by the user

**Nothing is watched unless `--watch` is given, outside git too.** A watching server does not compare
the disk at a question, so for up to about a second after an edit it answered from the old index and
did not say so (D344). The comparison does not need git: on the files of VS Code a question took a
median of 381 ms without a repository and 350 ms with one, at a load of about 14, and 28 ms with
`--watch`. In a linked worktree `--watch` is still ignored.

**One `--watch`, not one per kind.** `--watch-git` and `--watch-files` were considered. A watch on
`.git` sees commits and branch switches but no edits, so each question would have to compare the disk
all the same, and the hooks of `mast install-hooks` already index after both. If a second kind is ever
needed, `--watch` can take an optional value without breaking a config that passes it bare.

**A question may spend 2 s linking, not 0.7.** This gives up part of the 1 s agreed for a question after
one edited file. With 0.7 s the first answer about a function just changed in a widely used file was
often short, though it said so: 15 to 25 of 48 callers on VS Code. With 2 s it was whole in all four tries there
and in all eight on n8n. Where more than a hundred files wait it is still short, and the wait is
longer. A question with no file waiting is as before. Measured in X-26 of `EXPERIMENTS.md`.

## Amended 2026-12-25, with the fixes of the second bug hunt

**The settings are read again at each question (D374).** That is two small files, so nothing is kept to
compare them by. When they differ from what the server started with, it stops using its own index
connection and watcher and serves its checkout the way it serves a worktree, a path that already
existed for an index deleted under a running server (D350). It does not go back if the settings do.
Considered and not done: changing the settings inside the running parts, as six of them hold the
config; and restarting the watcher with the new ones, as `--watch` then has a second way to start for
an edit made a few times a year. A watching server that sees new settings therefore stops watching,
says so, and compares the disk at each question, which is what it does without `--watch`.

**The saved `config.json` holds only what nothing else does (D375).** It was a copy of every resolved
setting, so one deleted from `mast.config.json` lived on there. Dropping the file was considered: it
is the only place that keeps `mast init --extensions` and `--exclude`.
