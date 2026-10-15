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

## Not decided here

- **A subagent that Claude Code puts in a worktree** uses its parent session's server,
  which points at the main checkout (inferred from how MCP servers are configured, not
  measured). A server-side rule cannot see it, and by the figures above subagents did most
  of the worktree reading, so this decision does not reach most of it.
- **A state directory given as an absolute path, or one outside the worktree**, would
  make a worktree's server index the worktree into another checkout's index. Not guarded.
