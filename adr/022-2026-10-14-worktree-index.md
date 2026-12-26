# ADR 022 — A git worktree gets its own index and no watcher

**Date of decision:** 2026-10-14, by the user, choosing the first of two options put to
them. Part of release 0.5.0 (M7 in `proposals/release-0.5.0/TRACKER.md`). Instruments:
[`proposals/worktree-index/EVAL.md`](proposals/worktree-index/EVAL.md).

## Context

Grizzly's sessions read about 59% of their architecture-doc characters in sibling
worktrees or scratch clones (pl 5.6M of 9.7M, sv 4.76M of 7.8M; an upper bound, by a regex
on the command), and 78% (pl) and 72% (sv) of those characters were read by subagents
(`proposals/doc-search-quality/spikes/s02-grizzly-markdown-reads/summary.txt`, finding 5).
Whether those sessions had a working index is not measured. A server started
in a worktree built its own index and ran its own watcher; four grizzly servers were
running at once, two of them with about 22,900 open files each. The user does not want a
file watcher per worktree.

## Options put to the user

1. **Each worktree's server builds its own index and runs without a watcher.** Chosen.
2. Seed the worktree's index by cloning the main checkout's, then catch up. Spike s01 on
   nest (1,334 files) measured it correct (0 of 21,306 graph lines differ) but slower than
   a full index, 8.4 s against 6.5 s, because checkout gives every file a new mtime and the
   catch-up re-parses everything. It pays only with a content-hash skip, which is not
   built; deferred to 0.5.1 at the earliest.

## Decision

1. **A linked worktree is recognised from the files git writes**, not by running git: the
   nearest `.git` above the project root is a file naming a gitdir, and that gitdir holds
   a `commondir` file. A submodule's `.git` is also a file, but its gitdir has no
   `commondir`. (`src/store/worktree.ts`; the layout checked against a real
   `git worktree add` of this repository.)
2. **In a worktree, `mast serve` does not watch, even with `--watch`.** The flag is
   documented as selecting the default, and an MCP config that passes it is committed, so
   it is shared by every worktree; honouring it would bring back a watcher per worktree.
   `--no-watch` keeps its meaning everywhere.
3. **Everything else is unchanged.** The worktree's server builds and serves an index in
   its own state directory and holds that directory's writer lease (ADR 021). A file
   created there is invisible until `mast_reindex`, and `mast_search` reports it in
   `unindexed_files` meanwhile (inferred from `src/indexer/freshness.ts`, not run).
4. **A worktree finds mast through a global install** (the user's choice of three, the
   same day). A committed `.mcp.json` is used in every worktree, and grizzly's starts
   `typescript/node_modules/@spikedpunch/mast/dist/cli/index.js`, which a new worktree does
   not have until its dependencies are installed. The README now says to install mast
   globally and start it as `mast`. Rejected: `npx -y @spikedpunch/mast@<version>`, which
   can fetch over the network at every start; installing dependencies in each worktree.
   mast does not write `.mcp.json`, so this is guidance, not enforcement.

## Amendment, 2026-10-15: a state directory outside the worktree is refused (D279)

"A state directory given as an absolute path, or one outside the worktree" was left not
guarded above. Measured on 2026-10-15, it is worse than that sentence says, and it is now
decided.

Every route reaches it. From a worktree, `mast index . --state-dir <main>/.mast` printed
`files: 3 indexed, 0 skipped  chunks: +3 -2` and exited 0, leaving the main checkout's
index holding the worktree's file set; so did `MAST_STATE_DIR`; so did a committed
`mast.config.json` carrying an absolute `state_dir` — decision 4's hazard for `.mcp.json`,
one file over — and so did the worktree's own `mast serve --state-dir <main>/.mast`, which
is the server this bullet is about. None of them warned.

The consequence is the worst class this project has. With `src/wip.ts` on disk and indexed,
the worktree server's run left the main checkout answering `mast_search` for it with `[]`,
and the response carried no `index_empty` and no `unindexed_files` to say so. A caller
concludes the file is not there. The opposite direction is wrong too: asked from the main
checkout, a search for the worktree's own file returns it. `freshnessCause`'s
`root_mismatch` cannot see either, because its predicate is counted content and a worktree
shares almost every file with its main checkout — its doc says as much about why it counts
rather than compares roots.

5. **A worktree writes only its own index.** When the resolved state directory is outside
   the worktree root, writes are refused: `runIndex` throws for `mast index`, `mast init`,
   `mast_reindex`, a `--reindex` read, the startup reindex and the watcher — the one place
   every coarse write passes through — and the per-file refresh a read triggers, which
   writes through `populateFile` without passing `runIndex`, is skipped, so the read answers
   from the stored rows instead. The error names the worktree, the directory, and **which
   layer supplied the path** (`--state-dir`, `MAST_STATE_DIR`, the config file by name, or
   the default), because an unusable path is only actionable if the reader knows which of
   the three to change.

   Rejected: refusing the command outright, which would make a worktree whose MCP config
   carries an absolute state directory serve no mast tools at all — the outcome ADR 021
   rejected for the reader-only server. Rejected: a warning and continue, because the
   failure mode here is a wrong answer that looks like a right one, and a warning is what
   that class of failure survives.

   Two limits, named rather than solved. The rule is on the worktree, not on sharing: two
   unrelated checkouts deliberately sharing one state directory are untouched, since that
   is the container case `pickStateConfigCustomization` exists to survive. And it guards the
   index — rows, the stamp and the lock markers — not every incidental byte a server touches
   in the directory it was pointed at.

## Amendment, 2026-12-23: a worktree finds mast through `npx`, and setup writes it

Decision 4 is replaced, by the user. It rejected `npx -y @spikedpunch/mast@<version>` because it "can
fetch over the network at every start", and left `.mcp.json` as guidance.

- **Measured** (X-19 in `proposals/lazy-worktree-freshness/EXPERIMENTS.md`): at a fixed version `npx`
  starts from npm's cache, offline too, and answers take as long as with an installed mast. What it
  costs is the start (0.7 to 0.9 s, and 5 to 8 s where many packages are installed globally) and the
  memory of `npx` itself.
- **`mast setup claude` writes that server into the project's `.mcp.json`.** It touches only an entry it
  would have written, moves its version up and never down, and leaves out a source checkout, whose
  version may not be published. A global install is the faster choice and is documented as that.
- **The copy of the main checkout's index is made by the first `mast search` or `mast query` too**, not
  only by `mast serve` and `mast index --incremental`. With nothing to copy they still refuse: a full
  index can take minutes, and a search should not start one.
- **The state directory ignores itself in git**, through a `.gitignore` in it, when mast makes the
  directory or it is called `.mast`. In any other directory the file could hide what else is there.

Not done: a `mast worktree add` command, since `git worktree add` now needs nothing after it. Not
tested: Windows, where Claude Code may need `cmd /c` in front of `npx`.

## Not decided here

- **A subagent that Claude Code puts in a worktree** uses its parent session's server,
  which points at the main checkout (inferred from how MCP servers are configured, not
  measured). A server-side rule cannot see it, and by the figures above subagents did most
  of the worktree reading, so this decision does not reach most of it.
