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

3. **The reconciliation pass is the real work, and its mechanism is not decided here.**
   `getWatched()` has three consumers, all in `src/indexer/watcher.ts`: `findUnwatchedEntries`
   (the reconciliation that recovers files the OS watch never reported, D067),
   `watchedPathCount` (what a watch holds, S-7), and the `add(paths)` call that hands the
   recovered files back. `@parcel/watcher` has no equivalent call — it returns events and
   nothing else — so all three need a new source. Stage 1 below settles it by measurement; the
   candidates are a mast-side record of what exists, parcel's own `writeSnapshot` /
   `getEventsSince` pair, and dropping the pass for this backend if the gap it exists for turns
   out not to exist.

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

**Stage 1 — the reconciliation mechanism, by measurement. No production change.** Does parcel
deliver an event for a file created (a) before `subscribe` resolves, (b) in the same tick, (c)
after? On macOS and in the container. What does a `writeSnapshot` / `getEventsSince` round trip
cost on nest and n8n, against the walk mast does now? Then choose: a mast-side record, parcel's
snapshot, or no pass at all for this backend — and write the answer into this ADR.

**Stage 2 — a parcel-backed `FsWatcher` behind the existing seam.** `startWatchMode` already
takes a `watcherFactory`, so this is an implementation beside the current one, selectable and
reversible. `watchedPathCount` and the reconciliation take whatever stage 1 chose. Acceptance is
the existing `src/indexer/__tests__/watcher.test.ts` suite — 57 tests, including the fake-factory
ones — passing against the new backend, plus the `drive-watch` scenarios in
`spikes/s1-open-files/`.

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
  climbs back to native events. mast's own `StartWatchModeOptions` doc says it cannot prove
  liveness at all. Stage 1's measurement of (a) and (b) is adjacent to this and will say
  something about it; closing it is not this ADR's decision.
- **Linux load behaviour, and any kernel whose `fs.inotify.max_user_watches` differs from the
  Docker Desktop VM's.** Exceeding that ceiling fails with `ENOSPC`, which mast's degradation
  path appears to cover because it is written generically, and which has not been tested.

## Verified

Nothing yet: this ADR is the decision and the plan. Every number in the table above is measured
and its instrument is committed under `proposals/watcher-descriptors/spikes/`, including the
Linux container recipe.
