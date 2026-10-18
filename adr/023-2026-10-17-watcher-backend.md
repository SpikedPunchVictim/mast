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

5. **The published package gains its first native dependency. CHECKED 2026-10-17.**
   `@parcel/watcher` ships prebuilds for macOS, Linux (glibc and musl) and Windows on arm64 and
   x64; mast declares `engines: node >=22` and must not lose installability on a platform it
   cannot prebuild for.

   Checked with a stronger instrument than the clean-directory pack this ADR asked for: the
   integration harness's `local` target runs `pnpm build`, `npm pack`, installs the tarball into a
   fresh root, and **proves** the installed binary is the working tree's build by sha256 before
   running anything against it. Measured: the install pulled `@parcel/watcher-darwin-arm64` and its
   `watcher.node` — the prebuild, with no compiler invoked — and
   `serve-session-discovers-new-files` passed against the installed package, which is a live
   `mast serve` loading the backend and finding a file created after startup. Not checked: Linux
   and Windows installs, which would need a container and a Windows host.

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

1. **Flip the default and delete chokidar. DONE 2026-10-17.** `StartWatchModeOptions.backend`,
   `WatchBackend`, `factoryFor` and the `chokidar` dependency are gone, and `@parcel/watcher` is
   what `mast serve` builds. The seam lost `add` (a subscription over the root covers directories
   created after it), `FsWatcherOptions.ignored` and `FsWatcherOptions.ignoreInitial` — parcel has
   no initial scan to suppress — `countWatchedPaths`, and `ReconciliationInput`'s `watched` kind.
   `watchedPathCount` stays and reports one.

   The `watched` kind's other half followed it out. `getWatched()` was the only thing that could
   say which directories the watch did not know, so `findUnwatchedEntries` — whose one remaining
   caller always asked for the whole tree — became `findFilesInScope`, a walk from the root
   reporting the in-scope files and the directories it could not read. `roots`, `directories` and
   `isInsideRoot` went with the caller that needed them: chokidar records the project root as a
   child of its *parent*, and that parent is not mast's to scan.

   The rules are now two exported pure functions over one value built from config.
   `watchPathFilter(config)` canonicalises both roots and compiles the patterns once;
   `shouldWatchPath(filter, abs)` is the event rule; `isIgnoredPath(filter, abs, kind)` is the
   walk's, and it takes a `PathKind` because a file and a directory of the same name are different
   answers and only one of the two mistakes is cheap. `startWatchMode` is the wiring.

   `watcher.test.ts` paid for it. The dot-scope block's tests go direct against `isIgnoredPath`
   instead of through a factory's option — **15, not the 13 this plan said**, a figure written
   before it was counted (S-03) — and 14 after one is merged into another, now that "a path
   nothing has read" is not a distinct case. The file's total falls from 76 cases to 63, and the
   thirteen are:

   - **6** — the two-backend `describe.each` collapsed, halving its 12 parameterised cases to 6;
   - **4** — the `findUnwatchedEntries` block became `findFilesInScope`, 9 cases to 5: five carried
     over, one absorbed into a kept test, and three gone with the `watched` input they tested;
   - **2** — the two lost-events tests that existed only because chokidar watches a directory once
     told to, which a subscription does not need told;
   - **1** — the dot-scope merge above;
   - **1** — "refuses a backend name", a test of a choice that no longer exists;
   - **−1** — `watchPathFilter`'s canonicalisation test, which is new.

   Measured on this tree: `pnpm gate` exit 0, 196 files, 3,281 tests. The suite's pre-commit total
   is deliberately not quoted: it would be derived from this one rather than measured here, and
   the only test file whose case count changed is this one.

   Two defects were filed on the way, both by the same instruments this repo asks to be counted.
   One is D283: the re-walk test's comment claimed the walk throws, and its assertion could not
   tell a throwing walk from a recording one (S-04). The other is D284, which the adversarial
   review pass of this commit found *in this commit* — the rewrite had replaced a test that read a
   path's kind from the disk with one that wrote the kind by hand, so removing the `isBelowRoot`
   qualifier from the symbolic-link guard left all 63 cases green (S-09). Both are fixed here.
2. **Collapse `stop` into `close`, and re-measure what D161 and D259 pin. DONE 2026-10-17.**
   `WatchHandle.stop` existed for one reason: closing a chokidar watch of a large tree blocked the
   process for 23 to 59 s, so `serve` ended by exiting with the OS watches open (D161). It and
   `close` are now one method — end the work, wait for the batch in flight, release the
   subscription — and it never rejects, because `serve` reaches it from a floating promise when the
   writer lease is lost.

   Measured on nest (1,334 indexed files) with `stop` still shipped: leaving took **10 to 13 ms**
   over nine rounds across stdin close, SIGTERM and SIGINT, every one `code 0`. After the collapse,
   the same nine rounds: **9 to 20 ms**, with the watch actually closed. The control is
   `raw-fs-watch.mjs` on the same tree and day — 636 `fs.watch` *directory* handles still take
   **10,155 ms** to close (median 15 ms each) while 636 file handles take 6 ms — so D161's
   mechanism is intact and simply is not the one this backend pays. Instruments and outputs:
   `spikes/s2-close/serve-exit.parcel.nest.out.txt`, `serve-exit.parcel-close.nest.out.txt`,
   `raw-fs-watch.parcel-era.nest.out.txt`. The signal paths exit 0 where the D161-era record read
   `code 1`; that is D246, found later and already fixed.

   Re-reading D246, D258 and D259 for machinery that existed only to leave the watches open found
   one thing to keep and nothing to delete. `leaveWhenWorkIsDone` still ends by `process.exit` — not
   because of the watches, which are closed on its first line now, but because on a signal the MCP
   transport is still open and the loop would not drain; the exit code stays this function's to
   choose. `leaveNowOnSecondSignal` (D259) is about an index run being cut off, not a watch, and is
   unchanged, as is D246's `deferSignalExitToOwner`. `ShutdownDeps.stopWatching` is renamed
   `closeWatcher`, so the field says what now happens.
3. **Re-measure the symlink guard (D160), then retire what the measurement retires. DONE
   2026-10-17.** The plan's premise was that the guard had no caller left, because parcel does not
   follow links and reports a link's canonical target. The measurement says otherwise, and it is
   wrong in an instructive way: a fact about the *event* path was used to retire a guard on the
   *walk* path. Events never consulted the guard — `shouldWatchPath` has no link logic and never
   had — so delivery was never the guard's to give.

   Measured on a fixture of `symlink-fixture.sh` plus a link to a `.ts` file and a link to a
   directory. `mast index` indexes **1 file** on it: the walker's rule is that a symlink is never
   indexed, whether it points at a file or at a directory. The recovery's walk, as shipped,
   reported the three links as well — `linked`, `src/linked-dir`, `src/linkfile.ts` — and only an
   `lstat` per path narrowed that to the one real file. So the guard had a caller, and the caller
   was right: without it the gap re-walk would queue paths the run will never index. Delivery is
   unchanged either way — the five scenarios answer exactly as `drive-links.out.txt` recorded them
   on chokidar in 2026-10-09.

   So the *rule* stays and the *syscall* goes. `readdir` already reports which entries are links —
   measured, `isSymbolicLink=true isFile=false isDirectory=false` for all three — and the walk has
   that entry in hand, so `findFilesInScope` skips a link before it asks anything else. The `lstat`
   was what the retired backend's predicate needed, before it had a directory entry to read.
   `PathKind`, `StartWatchModeOptions.isSymbolicLink` and `isSymbolicLinkOnDisk` go with it, and
   `isIgnoredPath` takes a plain `isFile` again. If a filesystem ever reports a link as a non-link,
   the entry is treated as a file and queued — which is the harmless direction, and the only
   difference the removed guard bought.

   Instruments: `walk-links.mjs` with `walk-links.before.out.txt` and `walk-links.after.out.txt`,
   `drive-links.parcel.out.txt`, and `mast index` on the same fixture. `drive-links.mjs` loses its
   timing arm, which measured the cost of the `lstat`: the timing rows in `drive-links.out.txt` are
   a record now rather than something this build reproduces.
4. **Re-run the probe on nest and n8n against the shipped build. DONE 2026-10-17.** `probe.mjs`
   gained a `mast` arm — the shipped watcher, from `dist/` — and its old `chokidar` arm now refuses
   with the path to the figures it can no longer produce. Measured on the code that ships:

   | | this ADR's chokidar column, measured 2026-10-17 | the shipped build |
   |---|---|---|
   | nest, 2,228 files / 678 dirs | 1,334 open files; 1,965 paths; 15.6 s to ready | **1 open file; 1 reported path; 1.4–1.5 s** |
   | n8n, 32,760 files / 7,154 dirs | 17,182 OS watches; 9.2 min to ready | **1 open file; 1 reported path; 2.0–2.1 s** |

   `to_ready_ms` is the `onReady` callback, which is a 1,000 ms settle plus one catch-up, so the
   watched work is about half each figure. The open-file count is `lsof`'s `REG` delta across the
   start, and it is one — the state directory's snapshot — not one per path.

   `count.mjs` answers a second question, and no longer answers it the way it did when written:
   libuv's own accounting shows **0** OS watches on both trees against **1** reported, so `agree`
   is false. That is not a fault in the instrument; it is the measurement the `watched_paths`
   decision below needs.

   `drive-watch.mjs` refuses `chokidar` too, and its five-run record qualifies the "identical on
   both backends" claim stage 2 made from one run per side: two watched-extension steps have each
   printed "no batch" once in five, which the script cannot distinguish from an event arriving
   after its 1.5 s window (D286, S-12). The steps that fluttered are `change notes.md` and
   `change the new .ts`; the rest have not.

**The field meaning was a decision, and it was made 2026-10-17: `watched_paths` keeps reporting the
OS cost.** It says how many OS watches this server's file watch holds — one for the whole project
now — and `null`, never `0`, when it holds none. The field exists for D158, where the count that
filled a file table was one per path; it still answers that question, with a constant, which is the
honest reading of a backend that does not spend a handle per path, and the size of the project is
`indexed_files`. Measured with `count.mjs` on both trees: libuv's accounting holds none of it and
the field reports 1, so the number is a property of the backend rather than an observation about
the operating system. The documentation said "every file and directory under the project root",
which the chokidar backend made true and this one does not; the `mast_status` passage of
`MAST_SPEC.md` and `StatusResult.watched_paths`' TSDoc are rewritten to match. `MAST_SPEC.md`
§11.4, File Watching, describes the backend itself, and stage 4 writes it.

**Stage 4 — the record and the release.** Ledger rows for what this changes and for every guard
it retires; the 0.6.0 CHANGELOG; and the R1–R5 release checks, whose baselines the tracker already
records as stale.

The prose that names the retired backend, in one sweep rather than in each commit that retires a
piece of it, because a living document is not a thing any single commit owns: `MAST_SPEC.md`'s
`watched_paths` passage, its File Watching section (§11.4) and its dependencies table; the
state-directory layout, which gains the `watch-snapshot` file the parcel backend keeps its bookmark
in; `README.md`; `integration/README.md` and the three `integration/lib` and `integration/scenarios`
comments that explain why the harness polls; and the two living ADRs (016, 018) that reach their
conclusions through a mechanism that no longer exists. Dated records — `LEDGER.md`, the
`PLAN-EXCERPT.md` shards, `eval/results/`, the spike outputs, `.history/` — keep every mention, on
the same argument that exempts them from the no-line-citations rule: they are observations about a
version, not claims about this one.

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

Nothing is left unverified in the decision itself. Every number in the first table was measured and
its instrument is committed under `proposals/watcher-descriptors/spikes/`, including the Linux
container recipe.

Stage 2 adds no decision to this list, and changes no shipped behaviour: chokidar is still what
`mast serve` builds unless `backend: 'parcel'` is passed, which nothing in the shipped CLI does.
What it does add is the evidence that the swap is a swap — the same suite, 74 tests, run through
both backends; eight driven scenarios answering identically; and the four measurements named in
stage 2 above.

Stage 3 commit 1 is where shipped behaviour changes for the first time: `mast serve` watches with
`@parcel/watcher`, and `chokidar` is no longer a dependency. The parity figure above therefore
becomes historical rather than falsified — there is one backend left to run a suite against, and
the two-backend `describe.each` that produced the comparison is gone with it.

The reason the swap was made at all has now been re-measured on the code that ships, which was
commit 4: one open file and 1.4–1.5 s to ready on nest against 1,334 open files and 15.6 s; one
open file and 2.0–2.1 s on n8n against 17,182 OS watches and 9.2 min. Those are `probe.mjs`'s
`mast` arm at `probe.mast.nest.out.txt` and `probe.mast.n8n.out.txt`.
