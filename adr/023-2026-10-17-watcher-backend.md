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

**Stage 2 — a parcel-backed `FsWatcher` behind the existing seam, with gap recovery. DONE.**
`src/indexer/parcel-watcher.ts` is that backend; `startWatchMode({ backend })` selects it and
chokidar remains the default until stage 3. The seam's `getWatched()` became
`reconciliation()`, because the two backends can answer it in exactly two ways and neither
can answer the other's: `{kind: 'watched'}` (chokidar knows every path it holds) or
`{kind: 'changed'}` (a subscription over one directory knows only what changed since it was
built). `onGap()` is the recovery: any error from parcel's delivery callback means the batch
is not to be trusted, so mast walks the project and queues every file in scope, reusing
`findUnwatchedEntries` rather than writing a second walker. `watchedPathCount()` reports 1 —
one subscription, which on macOS is one FSEvents stream, which is what the field exists to
say (D158).

Three things were measured before they were written, and one of them was a defect.
`prune-map.mjs` showed which forms prune a directory subtree: an absolute path and the bare
string that resolves to one do, a glob does only when it names the directory (`**/node_modules/**`
prunes, `**/node_modules` does not), and a glob aimed at a *file* extension does not prune a
*directory* of that name at all — `**/*.png` left a directory called `icons.png` watched. That
last one is why the ignore list is `stateDir` and `.git` and nothing else: the forms that
reliably prune are the ones whose paths mast already knows, and a pattern it would have to
translate is a pattern whose failure mode is a missing event. Scope therefore stays in the event
filter, where a mistake costs a discarded event rather than a missed one. `catchup.mjs` showed the window is real (a file
written between the snapshot and the subscription going live produced no event) and that the
snapshot pair recovers it (2/2 runs). `path-spelling.mjs` found that **parcel reports the
canonical spelling whatever it is subscribed with**, so on a root reached through a symlink
every event failed the scope test — a watch announcing readiness and delivering nothing
(D282). Fixed by canonicalising the root and the state directory once at `startWatchMode`'s
boundary, with D279's canonicaliser moved to `src/store/paths.ts`; reverting it fails the
parcel case and leaves the chokidar case green, which is why nothing had caught it before.

Pinned: the real-backend block in `src/indexer/__tests__/watcher.test.ts` runs through both,
6 tests each, with the counting expectation differing between them deliberately; `parcel-watcher.test.ts`, 20 tests, drives
the adapter through an injected API for the states a native module will not produce on demand;
and `drive-watch.mjs` answers all eight scenarios identically on both backends. Full evidence
in `proposals/watcher-descriptors/PROPOSAL.md`.

**Stage 3 — parcel becomes the default; chokidar goes.** Four commits, in this order, each with
`pnpm gate` green. The order matters: the deletion is mechanical and the guard retirements are
not, so the measurement each retirement needs comes before the retirement itself.

1. **Flip the default and delete chokidar.** `factoryFor`'s default becomes the parcel factory;
   `WatchBackend`, `options.backend` and the `chokidar` dependency go; the seam loses `add`
   (nothing to add to), `watchedPathCount` stays, and `FsWatcherOptions.ignored` goes with the
   only backend that asked about a path before reading its type. `isIgnored` stays — the rescan's
   walk uses it — but it stops being handed to a backend as a predicate, which means a pure
   `isIgnoredPath(filter, abs, isFile, isSymbolicLink)` exported from `watcher.ts` and the 13
   tests in `watcher.test.ts`'s dot-scope block rewritten against it directly instead of through a
   factory's option. `countWatchedPaths` and `ReconciliationInput`'s `watched` kind go too.
2. **Collapse `stop` into `close`, and re-measure what D161 and D259 pin.** `WatchHandle.stop`
   exists for one reason — closing a chokidar watch of a large tree cost 23 to 59 s, so `serve`
   ended by `process.exit` with the watches open — and parcel's `unsubscribe` was measured at 4 ms
   per subscription. Before the collapse: re-run `spikes/s2-close/serve-exit.mjs` on nest against
   the shipped build, and `raw-fs-watch.mjs`, so the exit time is measured rather than assumed;
   then `shutdown.ts`'s `stopWatching` becomes a close, and the D246/D258/D259 machinery around it
   is re-read for anything that existed only to leave the watches open.
3. **Re-measure the symlink guard (D160) before removing it.** The per-path `lstat` exists because
   chokidar followed symlinks and the walk does not. Parcel does not follow them at all, and
   reports a link's canonical target, so the guard has no caller left — but that is measured, not
   inferred: `spikes/s1-open-files/symlink-fixture.sh` and `drive-links.mjs` again, with a fixture
   of its own, and the result recorded before the `lstat` comes out.
4. **Re-run the probe on nest and n8n against the shipped build.** `probe.mjs` against the parcel
   build, which is the ADR's own table re-measured on the code that ships: the open files, the time
   to ready, and the count a watch holds. Its chokidar arm is historical from commit 1 onward, and
   so are `count.mjs`'s and `drive-watch.mjs`'s — the instruments stay as the record of what was
   measured, and `EVAL.md` says which rows can no longer be reproduced from this build.

Then the field meaning, which is a decision rather than a measurement: `watched_paths` reports one
subscription where its own documentation (the `mast_status` section of `MAST_SPEC.md`) says "every
file and directory under the project root", and on Linux the OS still holds one inotify watch per
directory beneath it. `MAST_SPEC.md` §11.4, File Watching, is where the backend itself is
described, and stage 4 writes it.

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

Stage 2 adds no decision to this list, and changes no shipped behaviour: chokidar is still what
`mast serve` builds unless `backend: 'parcel'` is passed, which nothing in the shipped CLI does.
What it does add is the evidence that the swap is a swap — the same suite, 74 tests, run through
both backends; eight driven scenarios answering identically; and the four measurements named in
stage 2 above.
