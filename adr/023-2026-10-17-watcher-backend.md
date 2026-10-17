# ADR 023 — The watcher backend: watch directories, not files

**Date of decision:** 2026-10-17, by the user, on the measurement recorded in
`proposals/watcher-descriptors/PROPOSAL.md`. Part of release 0.6.0.

## Context

`mast serve` watches the project with chokidar 5, which calls `fs.watch` on every file it is
not told to ignore. On macOS that is one open file per watched path for as long as the server
runs; on Linux it is one inotify watch per path, against a per-user ceiling. Six servers of
0.4.0 held 94,528 of this machine's 122,880 file handles between them and every process on the
machine stopped being able to open files (D158).

Step 1 of that fix (2026-10-09) stopped watching files whose extension is never indexed. The
cost stayed proportional to the tree, and step 2 — one watch for the whole tree — was left in
reserve, to be spiked against `fs.watch(root, { recursive: true })`.

Measured 2026-10-17, against `@parcel/watcher` 2.6.0 instead, which is what the grepmax project
runs in production (`spikes/s4-parcel/probe.mjs`, `linux-probe.mjs`, `delivery.mjs`):

| | mast today (chokidar) | `@parcel/watcher` 2.6.0 |
|---|---|---|
| nest, 2,228 files / 678 dirs — macOS | 1,334 open files; 1,965 paths; 15.6 s to ready | **1** open file; 2.1 s |
| n8n, 32,760 files / 7,154 dirs — macOS | 17,182 OS watches; 9.2 min to ready | **1** open file; 2.6 s |
| a 32,760-file tree — Linux, in a container | 39,965 inotify watches; 1 open file; 2,039 ms | 7,205 watches; 5 open files; 202 ms |
| `close`/`unsubscribe` on nest | 23–59 s (D161) | 4 ms |
| a symlinked directory outside the root | followed, watched, held (D160) | not watched at all |

The nest column reproduces `s1-open-files`' own figure exactly (1,334 regular files, none of
them directories), which is the cross-check that the instruments agree. Delivery was measured
separately, because a cheap watcher that misses events is worse than an expensive one: create,
change, delete, a rename as create+delete, and a directory two deep all arrive.

The mechanism is one sentence: **inotify and FSEvents watch directories, and chokidar watches
files.** Everything in the table follows from it.

## Decision

1. **`@parcel/watcher` replaces chokidar as the file-watching backend.** It replaces rather
   than joins: mast keeps one watcher, and the dependency that grows is a native one.

2. **What it buys, beyond the numbers, is three workarounds it retires.** `WatchHandle.stop()`
   exists only because closing a chokidar watch of a large tree costs 23 to 59 s (D161), which
   is why `mast serve` ends by `process.exit` with the OS watches left open; a close that costs
   4 ms collapses `stop` and `close` into one method. The per-path `lstat` in `isIgnored` exists
   to blunt a symlink chokidar follows and parcel does not (D160). Both removals are changes to
   guards, so each gets its own measurement before it goes — this ADR authorises the backend,
   not the deletion of a guard on the strength of one column of a table.

3. **The reconciliation pass is the real work, and it grew when it was measured.** `getWatched()`
   has three consumers, all in `src/indexer/watcher.ts`: `findUnwatchedEntries` (the
   reconciliation that recovers files the OS watch never reported, D067), `watchedPathCount`
   (what a watch holds, S-7), and the `add(paths)` call that hands the recovered files back.
   `@parcel/watcher` has no equivalent call — it returns events and nothing else — so all three
   need a new source.

   **Stage 1 answered 2026-10-17.** The pass stays, because the window it exists for exists
   here too: a file created while the subscription is being established produces no event. What
   replaces `getWatched()` as its *input* is mast's own walk, kept — it is needed anyway to build
   the index, and it costs one traversal on both platforms where parcel's snapshot pair costs one
   on Linux too (15 + 21 ms against 3 ms) and a state file of about fifty bytes per file. The
   snapshot pair is *not* rejected: on macOS it is 30 bytes of event ids and either call is
   milliseconds whatever the tree's size, so it is taken **as the bound on the catch-up** — a
   snapshot at the start of the startup walk, `getEventsSince` after `subscribe` resolves, and a
   handful of paths rather than a second walk.

   And a second mechanism is needed beside the pass: a subscription made within about half a
   minute of a large write answers with a burst of `create` events for files that already
   existed, and with `Events were dropped by the FSEvents client. File system must be re-scanned.`
   errors — 769 creates and 9 errors on a tree written seconds earlier, and none at all on the
   same tree at 30 seconds, at 120 seconds, or at twenty minutes. Dropped events are the failure the watcher exists to prevent,
   so **a re-scan response to that error is a prerequisite of this swap, not an adjacent idea**,
   and it is what the bulk of grepmax's `watcher-manager.ts` is for. Stage 2 below carries it.

4. **`chokidar` is deleted in the last stage, not kept as a fallback.** A second backend is a
   second event set to test and a second set of failure modes, and mast already degrades
   correctly with no watcher at all — the watcher is an optimisation, and every read is
   correct without it (`mast serve` names the degradation and serves on). If a platform cannot
   load the native module, that is the path it takes.

5. **The published package gains its first native dependency.** `@parcel/watcher` ships
   prebuilds for macOS, Linux (glibc and musl) and Windows on arm64 and x64; mast declares
   `engines: node >=22` and must not lose installability on a platform it cannot prebuild for.
   Checked with `pnpm pack` into a clean directory in the last stage, not assumed.

## Stages

Each stage ends with `pnpm gate` green and its own commit. The swap is reversible until
stage 3 flips the default, and stage 1 changes no production behaviour at all.

**Stage 1 — the reconciliation mechanism, by measurement. No production change. DONE.** The
pass stays and mast's own walk feeds it; the snapshot pair is taken only to bound the catch-up
after `subscribe`, where on macOS it is 30 bytes of event ids and either call is milliseconds at
any tree size, and on Linux it is the traversal itself. The replay and the dropped-event errors
were tied to a tree written within about half a minute, by running the probe against the same
20,000-file tree at three ages. Instruments: `spikes/s4-parcel/stage1.mjs`, `gap.mjs`,
`aged.mjs`, and `snap-linux.mjs` in the container. One earlier reading of this — that the
snapshot route was broken because it wrote 30 bytes — was wrong, and is corrected in the
proposal rather than deleted.

**Stage 2 — a parcel-backed `FsWatcher` behind the existing seam, with gap recovery.**
`startWatchMode` already takes a `watcherFactory`, so this is an implementation beside the
current one, selectable and reversible. Three pieces: the event mapping, the source for
`watchedPathCount` and the reconciliation, and **a re-scan response to the dropped-events
error**, which stage 1 made a prerequisite. Acceptance is the existing
`src/indexer/__tests__/watcher.test.ts` suite — 57 tests, including the fake-factory ones —
passing against the new backend, plus the `drive-watch` scenarios in
`spikes/s1-open-files/`, plus a fixture that raises the error and asserts the index is walked
again rather than trusted.

**Stage 3 — parcel becomes the default; chokidar goes.** Delete the dependency and the
`add`/`getWatched` members of the seam; collapse `stop` into `close` and re-measure the exit
paths D161 and D259 pinned; re-measure the symlink guard before removing it, with a fixture of
its own; re-run `spikes/s4-parcel/probe.mjs` on nest and n8n against the shipped build.

**Stage 4 — the record and the release.** Ledger rows for what this changes and for every guard
it retires; `MAST_SPEC.md` §11.4 and the state-directory layout; the 0.6.0 CHANGELOG; and the
R1–R5 release checks, whose baselines the tracker already records as stale.

## What this does not decide

- **One daemon for the machine.** grepmax routes every session through one daemon and bounds
  its watching by session leases, which is ADR 021's rejected option 4 built rather than
  argued. It is a bigger change than this one and a separate decision; nothing here forecloses
  it, and a backend that costs one handle per tree makes it cheaper.
- **The FSEvents gap.** grepmax detects a gap in event delivery, falls back to polling and
  climbs back to native events. **Stage 1 found the gap is real here** — thirteen dropped-event
  errors on a freshly written 20,000-file tree — so this is no longer adjacent to the decision
  but part of it, and decision 3 and stage 2 carry it. What is *not* decided is how mast should
  respond beyond re-scanning: grepmax's poll-mode fallback and climb-back are one answer, and a
  re-walk on the error alone may be enough here, because mast's index is correct without a
  watcher and its freshness surfaces already report staleness.
- **Linux load behaviour, and any kernel whose `fs.inotify.max_user_watches` differs from the
  Docker Desktop VM's.** Exceeding that ceiling fails with `ENOSPC`, which mast's degradation
  path appears to cover because it is written generically, and which has not been tested.

## Verified

Nothing yet: this ADR is the decision and the plan. Every number in the table above is measured
and its instrument is committed under `proposals/watcher-descriptors/spikes/`, including the
Linux container recipe.
