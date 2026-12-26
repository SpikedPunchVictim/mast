# Open files held by a watch (D158)

**Status:** first step done 2026-10-09. No ADR: nothing here changes a stored format or a
public surface. The second step is in reserve.

## What was found

A `mast serve` watches its project with chokidar 5, which calls `fs.watch` on every file it
is not told to ignore (`node_modules/chokidar/handler.js`, `_watchWithNodeFs`). On macOS that
is one open file per watched file for as long as the server runs. Six servers of the
installed 0.4.0 held 94,528 of the machine's 122,880 (D158), and every process on the
machine began failing with `ENFILE`.

The watcher's `ignored` callback pruned directories only. A file was judged by its extension
when an event for it arrived, after it was already being watched.

## Step 1, done: a file that is never indexed is not watched

`isIgnored` in `src/indexer/watcher.ts` now applies `shouldWatchPath` to a path known to be
a file. chokidar passes the path's `stats` the second time it asks, and reconciliation passes
the directory entry's type. A path whose type is not known is not judged by its extension,
because a directory can be named `icons.png`.

Measured with `spikes/s1-open-files/count.mjs` (real chokidar, `startWatchMode` of the built
`dist/`, `lsof` on the process before the watch and after it settles):

| Open files a watch holds | Before | After |
|---|---|---|
| this repository (219 files indexed) | 1,026 | 219 |
| nest `c3bc75c97` | 1,658 | 1,334 |

Directories hold none in either column: `lsof` shows the difference as regular files only.

`spikes/s1-open-files/drive-watch.mjs` drives the built watcher in a temporary project: a
change to an existing `.ts`, a new `.ts`, a change to it, a rename of `notes.txt` to
`notes.md`, a change to that, and a `.ts` in a new directory each start a batch; a change to
a `.png` does not. Output in `drive-watch.out.txt`.

## Reviewed after the commit

A separate review drove the built watcher through 40 steps against the same watcher with
the file rule switched off (renames across the extension boundary, new directories two
deep, symbolic links, a named dot directory, deletes, saves by rename) and found no event
lost. Its scripts are not in the repository. It found two things the first version of this
record did not say (the second is its finding, read against the code and not run again here):

- A symbolic link is followed by chokidar and not by the walk, so the files of a linked
  directory are watched, held open and never indexed. That is older than this change. Run
  again here on `symlink-fixture.sh` (one file, and a link to a directory of eight): 9 open
  files for one indexed file. Filed as D160. Telling chokidar not to follow links brings the
  fixture to 1 (`symlink-links-not-followed.json`), and stops a project whose root is itself
  a link from being watched at all: 2 batches for the real path, 0 for the link
  (`drive-linked-root.out.txt`). That change was not kept. What was: the ignore rule asks
  the disk whether a path below the root is itself a link, and ignores it. The fixture
  holds 1 open file, a linked root gets its batches, and a change reached through a link
  starts none (`drive-links.out.txt`). What the extra question per path costs a start on nest is not
  separated from the load: alternated, 231 to 466 ms asking and 234 to 652 ms not
  (`drive-links.out.txt`, three rounds); in
  two runs one after the other, a median near 550 ms of eight asking and near 250 ms of six
  not (`start-and-close.out.txt`).
- Closing the watcher blocks the process for 23 to 59 s on nest, in the build before any
  of this as well. Filed as D161; see "Leaving without closing" below.
- At each start, reconciliation hands the watcher every link to a file that is not indexed,
  because chokidar ignores it by the file it points at and the directory listing reports a
  link. The watcher ignores it again. Nothing is indexed or lost; neither corpus has one.

The 219 above was this repository when measured; it has 221 indexed files now and the watch
holds 221.

## Not measured

- The grizzly projects the six servers were watching. The 0.4.0 they run is not this build,
  and what share of their 22,469 files has an indexed extension is not known.
- Linux and Windows. Both numbers are macOS.
- Why directories hold no open file. That libuv watches a directory through FSEvents on
  macOS is recalled, not checked here.

## Leaving without closing (D161, 2026-10-10)

**Where the time goes** (`spikes/s2-close/raw-fs-watch.mjs`, nest, Node v24.18.0, macOS, no
chokidar): closing an `fs.watch` on a directory blocks for about 45 ms (median of 636), and
on a file for nothing. 636 directory watches close in 28.8 s; 636 file watches in 1 ms.

**What ends a process holding them** (`exit-without-closing.mjs`): `process.exit` with the
watches open, 0.11 s. Letting the event loop run dry, with `unref()` or with
`persistent: false`, 27 and 29 s. So the cost is paid whenever the handles are closed, by
the program or by Node at the end, and not when the process is ended by `process.exit`.

**Decided** (the user's choice between this and the single recursive watch): `mast serve`
no longer closes the watcher when its client goes. It stops the watcher's work, waits for
an index run that is under way, closes the index and calls `process.exit`.

| `mast serve` on nest, time to leave | before | after |
|---|---|---|
| stdin closed | 23.1, 25.5 s | 12, 9, 9 ms |
| SIGTERM | 22.9, 22.2 s | 9, 9, 11 ms |
| SIGINT | not run | 16, 11 ms |

Measured by `serve-exit.mjs` on the real server, on a loaded machine (load average 5.7
before, 10 after). Exit code 0 on stdin close and 1 on a signal, before and after: the 1 is
the lock module's own signal handler, which is not changed.

**A client that leaves during a batch** (`serve-exit-mid-batch.mjs`, a copy of nest's
`packages/common`, one run): the server left 1.9 s later with exit 0, and the file written
just before was indexed.

**What the review found, and the fix to the fix.** The first version waited only while the
structure lock was held or wanted. A reviewer asked to break it did:

- An index run walks the project before it takes its first lock. A client that left in
  that window ended the server with exit 0 and the run not done. Reproduced here on nest
  with an empty state directory (`serve-exit-early.mjs`): stdin closed 300 and 600 ms after
  the start, exit 0, no `index.json`. The build before any of this finished the run.
- A `mast_reindex` whose client closed stdin straight after got no answer (the reviewer's
  run; re-run here after the fix, and the answer arrives).
- The reason the code gave for waiting, a lock directory left behind, is false:
  `proper-lockfile` removes it on exit. The cost of a run cut off is an index left behind
  the files, or empty, with exit 0.

So the exit now waits for the run itself (`isIndexRunInFlight`, counted around
`runIndex`), not for a lock. With it both early closes finish the run and leave after 5.0
and 4.3 s (`serve-exit-early.nest.out.txt`).

**Not done, not measured.**

- `WatchHandle.close()` still closes every watch and is as slow. Nothing in `src` calls it
  now; the tests do, on trees of a few files.
- A server started with `--no-watch`, or whose watcher failed to start, ends as before: when
  its event loop runs dry.
- On a signal, once any lock has been taken in the process, the lock module's handler
  ends it at once with exit 1, run under way or not, as before. Only a server that never
  took a lock (`--no-startup-reindex`, no batch yet) leaves by the new path, with exit 0;
  the reviewer measured that the build before did not leave at all in that case.
- A tool call other than `mast_reindex` still being answered when the client goes is cut
  off. What it writes is one transaction.
- `graph.db-wal` was left behind in 3 of the reviewer's 18 exits and in none of the runs
  here. The cause was not found. The next process reads through it.
- If stdin closes before the watcher has been started, nothing is listening for it. Not
  changed and not measured.
- Linux and Windows. Whether closing a watch costs anything there is not known.
- No test times an exit. The numbers above are the two scripts' and need a large tree.

## Stage 1 (ADR 023): what replaces `getWatched()` — answered

`spikes/s4-parcel/stage1.mjs`, `gap.mjs` and `aged.mjs`, on 20,000-file trees, macOS, 2026-10-17.

### The reconciliation pass cannot be dropped

A file created while the subscription was being established produced no event, where one created
in the same tick as `subscribe` resolving did. So the window is between "mast has walked the tree"
and "the subscription is delivering" — which is the window D067's reconciliation covers, and it
exists with this backend too.

### Two behaviours the swap inherits, and how short-lived they are

Against a tree written seconds earlier, a subscription answers with a burst of `create` events for
files that already existed, and with `Events were dropped by the FSEvents client. File system must
be re-scanned.` errors. Both are gone by the time the tree is half a minute old:

| age of the tree at `subscribe` | creates replayed | dropped-event errors |
|---|---|---|
| 0 s | 769 | 9 |
| 30 s | 0 | 0 |
| 120 s | 0 | 0 |
| twenty minutes | 0 | 0 |

So neither is a property of a busy repository. Both belong to subscribing **within about half a
minute of a large write** — a fresh clone, a `git checkout`, a `rebase` — and in that case the
files really were just written and mast's startup walk is about to read them anyway. The burst is
redundant work, not a wrong answer. The errors arrive in the subscribe callback's `err`, so they
are handleable; the first one seen today killed a process instead, because it arrived after
`unsubscribe`, when no handler was left.

### The mechanism: mast keeps its own walk, and the snapshot bounds the catch-up

`writeSnapshot` / `getEventsSince` is the candidate that looked like a replacement for the
reconcile walk, and it works — measured on both platforms, and its cost is a different shape on
each:

| | macOS | Linux |
|---|---|---|
| what the snapshot holds | **30 bytes**: an FSEvents device id and event id | a listing: **258,392 bytes** for 5,111 files |
| `writeSnapshot` | 1 ms | 15 ms |
| `getEventsSince` | 17 ms, and it reports exactly the changes made since | 21 ms, likewise |
| mast's own recursive readdir walk, same tree | — | 3 ms |

So on macOS a snapshot is a bookmark into the event stream and costs nothing however large the
tree is; on Linux it is the traversal itself, writing about fifty bytes per file into the state
directory. The README says as much — FSEvents and Watchman are cached, everything else is
"brute force" — and it is now measured.

**Chosen: keep mast's own reconcile walk, which is needed anyway to build the index and costs one
walk on both platforms, and use the snapshot pair only to bound the catch-up** — taken as the
startup walk begins, so that after `subscribe` resolves `getEventsSince` answers "what changed
while we were walking" with a handful of paths rather than a second full walk. Rejected on the
measurement: replacing the walk with the snapshot pair, which on Linux costs five times a walk
(15 + 21 ms against 3 ms) and a state file proportional to the tree, to answer a question mast's
walk already answers.

### Corrected: the snapshot route was called broken and is not

An earlier reading of this measurement, committed the same day, said the snapshot wrote "30 bytes
for a 20,000-file tree, which is not a listing of it", and withdrew the route as nonsense. The 30
bytes are `5792934592\n1792227147663634000` — an FSEvents device id and event id, which is
exactly what a bookmark should be, and which is why nothing is proportional to the tree on macOS.
`getEventsSince` reported no changes because nothing had changed between the two calls: the first
test took a snapshot and asked immediately, without touching the tree. The route was working
throughout, and the misreading was mine.

## Stage 2 (ADR 023): the parcel backend, beside the chokidar one

`src/indexer/parcel-watcher.ts`, and two questions added to the `FsWatcher` seam. Built
2026-10-17. Chokidar is still the default; `startWatchMode({ backend })` selects either, which is
what stage 3 flips.

### What the seam had to change, and why it is two questions and not one

`getWatched()` was one question with one answer — every path the watch holds — and it has three
consumers. A subscription over one directory cannot answer it at all: it does not know what it has
seen, only what changed since it was built. So the question became `reconciliation()`, returning
either `{kind: 'watched', watched}` (one OS handle per path: chokidar, unchanged in behaviour) or
`{kind: 'changed', paths}` (one subscription: parcel). `add()` stays on the seam and is a documented
no-op for parcel, because chokidar watches a directory only once told to and a subscription over the
root is already watching everything beneath it.

The second question is new and has no chokidar answer: `onGap()`. Chokidar is handed one event per OS
watch and has no batch to drop; parcel reports a delivery failure through its subscribe callback.

### Measured before the mapping was written: what `ignore` can and cannot express

`spikes/s4-parcel/prune-map.mjs`, six shapes, one write to each, under each candidate entry:

| `ignore` entry | prunes the directory subtree? | would prune a directory named `icons.png`? |
|---|---|---|
| `**/node_modules/**` (glob) | yes — suppresses the files under it | — |
| `**/node_modules` (glob, no `/**`) | **no** | — |
| `node_modules` (bare string) | yes — resolved to an absolute path first | — |
| an absolute path | yes | — |
| `**/*.png` (glob) | **no** | **no** — the directory is left watched |
| a RegExp | unreliable (matched against a relative path) | — |
| a RegExp carrying a flag | throws: `RegExp ignore patterns must not have flags` | — |

So the forms that prune a directory reliably are the two that name it as a path, and a glob prunes
only when the pattern names the directory itself. What no form can express is mast's own rule, which
is per *file*: an entry that suppresses a `.png` file must not touch a directory called `icons.png`,
and a glob aimed at an extension does exactly that. Measured, `**/*.png` left the directory watched,
so this particular mistake is not reachable by the glob route — but the two mechanisms are still not
interchangeable, and only the paths mast already knows are safe to hand over. So the mapping passes
**absolute paths only**: the state directory, and `.git` unless `include_dot_dirs` names it. Everything else stays
where it already was, in the event filter — and that is the safe direction, because the two mistakes
are not equal. An event filter that disagrees costs a discarded event; an ignore list that prunes too
much costs events mast needed, which is an index that is quietly stale. The filter also distinguishes
a file from a directory of the same name, and parcel's matcher cannot, so the rules are not
interchangeable however the mapping is written.

### Measured: the window is real, and the snapshot pair closes it

`spikes/s4-parcel/catchup.mjs`, run twice, same result both times, against the order mast uses
(snapshot, write, subscribe, write):

- the subscription delivered `create src/after-live.ts` and **nothing else** — the file written
  between the snapshot and the subscription going live produced no event, which is D067's window
  existing under this backend too;
- `getEventsSince` reported **`create src/in-the-window.ts`** — so the catch-up is not decoration,
  it is the only thing that recovers that file.

It also reported changes nobody made, on a tree written seconds earlier: the root itself, the parent
directory, and every file in it. That is stage 1's replay burst, seen from the other side — the same
half-minute window after a large write — and its cost is one batch for files the startup walk is
reading anyway.

### The defect this stage found, and the fix

Two of the parcel tests failed on delivery while the chokidar ones passed. The cause was measured
rather than assumed (`spikes/s4-parcel/path-spelling.mjs`): **parcel reports the canonical spelling of
every path, whatever it was subscribed with.** `relative('/var/folders/…', '/private/var/folders/…/x.ts')`
leaves the root, so on any project root reached through a symlink every event failed the scope test —
a watch that announced readiness, reported holding one subscription, and delivered nothing. Filed as
D282; macOS hits it by default for temporary roots, since `tmpdir()` is under `/var`.

Fixed by canonicalising the project root and the state directory once, at `startWatchMode`'s boundary,
so every path it compares is one spelling. The canonicaliser D279 wrote moved from
`src/store/worktree.ts` to `src/store/paths.ts` and both callers use it. Reverting the two calls makes
the parcel case fail after 45 s and leaves the chokidar case green — which is also the explanation for
why nothing caught it earlier: chokidar reports a path exactly as it was given, so the two spellings
had never met.

### The recovery from a lost batch

`onGap` → walk the project → queue every file in scope. The walk is `findUnwatchedEntries` handed
"the watch holds the root and no children", which is exactly the state a dropped batch leaves behind,
rather than a second walker written beside it. Any error from parcel's delivery callback is treated as
a gap: classifying by message would be a string match against a native error, and a spurious re-walk
costs one walk where a mis-classified lost event costs a stale index.

### Unmeasured, and named as such

The catch-up's cost in the shipped path: what the replay burst becomes once it has been through
`shouldWatchPath` and the 500 ms debounce, on a real tree at server start. The burst itself is
measured (stage 1), and the filter's effect on it is not — this is the one figure the rest of this
proposal would normally carry, and it needs a server started against a freshly cloned repository
rather than a spike.

The symlink rule (D160) on the parcel event path: `isIgnored`'s symlink check is consulted by
chokidar's `ignored` predicate, and parcel's event path and its catch-up go through `shouldWatchPath`
alone. Measured while reviewing `df27550`, this is benign for the cases that were driven — a link to a
file and a link to a directory outside the root both delivered the *canonical* target and nothing for
the link or for anything reached through it, and the target is the path the walker indexes too. What
is not driven: a *dangling* link, and a link whose target is itself inside the project. Both are
bounded by the same property — the paths a batch is handed are informational and the run rescans the
manifest — so neither can make the index wrong, which is why this is recorded rather than fixed.

### What is carried forward, not decided here

- **What `watched_paths` means for this backend.** It reports **1** — one subscription, which on
  macOS is one FSEvents stream and is the number the field exists for (D158). It is not the tree. On
  Linux the same backend still holds one inotify watch per *directory* (7,205 for a 32,760-file tree,
  stage 1), which this count cannot know without a walk. `MAST_SPEC.md` §11.4 currently says "every
  file and directory under the project root", which will need the second reading when stage 3 makes
  this the default. S-7's remainder, and a decision for stage 3 rather than a measurement to make here.
- **The worktree case (S-4).** Unmeasured here; unaffected by this stage.
- **Installability.** `pnpm add @parcel/watcher@2.6.0` on this machine ran
  `node scripts/build-from-source.js` and succeeded, so the prebuild path ADR 023 decision 5 depends
  on was **not** exercised. Stage 3's `pnpm pack` into a clean directory is what tests it.

### Evidence that the two backends are interchangeable here

- `src/indexer/__tests__/watcher.test.ts` runs `startWatchMode`'s own block through both backends,
  `describe.each` over `['chokidar', 'parcel']`: **6 tests each**, of the file's 76. The counting
  expectation differs between them deliberately and is stated in the test (`HELD_PATHS`). The other
  64 are pure (`WatchScheduler`, `shouldWatchPath`, `findUnwatchedEntries`) or drive a fake, and
  never construct a backend — so the parameterised block is the whole of the parity evidence in the
  suite, and quoting the file's total as a parity figure would overstate it. Corrected after the
  review of `df27550`.
- `spikes/s1-open-files/drive-watch.mjs` takes the backend as an argument and prints what it was
  given, `watchedPathCount()` at readiness, and one line per scenario. All eight scenario lines are
  the same on both (`drive-watch.out.txt`, `drive-watch.parcel.out.txt`); the two files differ in
  their first two lines, and saying "byte for byte" about them was wrong when it was written — the
  chokidar file also predated the banner, so the pair came from two versions of the script. Both were
  re-run from one version for this. The count is what makes the pair evidence: on the same tree it is
  **3** on chokidar (the root as chokidar records it under its parent, `src/`, and `old.ts`) against
  **1** on parcel, so each file says which backend produced it rather than relying on the argument it
  printed. The review of `df27550` reported this as 4 against 1; deriving it from the committed
  output gives 3, because the `.png` and `.txt` in the fixture are ignored by extension and never
  watched at all — the D158 rule, visible in the count.
- `src/indexer/__tests__/parcel-watcher.test.ts`, 20 tests, drives the adapter through an injected API
  for the states a native module will not produce on demand: a module that will not load, a snapshot
  that cannot be written, a subscription closed before it goes live, a dropped batch.


## Step 2, done: the holding is reported

Step 1 left the second half of the problem untouched: nothing counted or reported what a
watch holds, on any surface. `mast_status` now answers with `watched_paths` — every file and
directory the watch is responsible for, or `null` when the server answering holds none, which
is never rendered as `0`.

The number is chokidar's own `getWatched()`, counted over every directory it names. That it is
also the OS cost is measured, not assumed: with the built watcher, a fixture of 43 paths holds
43 `FSEventWrap` resources, and one of 9 holds 9 (`spikes/s3-in-process/count.mjs`). A watch of
nest holds **1,965** where the watch before step 1 held 2,228 files, and `lsof` and this count
agree on it. The two instruments are separate: `count.mjs` in `s1` counts open files with
`lsof`, and this one asks libuv what it is holding.

Measured on n8n as well, and this is the number the reserve option is sized against: a watch
of it holds **17,182** paths, took **9.2 minutes** from start to ready, and reported **5,575
directories it could not list** during reconciliation — of the 7,155 the tree has. The cause of
those failures is not established, and two things are known about the state they occurred in:
`ulimit -n` was 1,048,576, so it is not a per-process descriptor limit, and the machine's file
table stood at 75,736 of 122,880 with seven `mast serve` processes running, five of them days
old. What was not done is the measurement that would settle it: re-running the watch would have
added some 17,000 handles to a table already at 62%, which is the configuration in which the
original outage happened, on a machine somebody is working on. Until it is settled, the failures
are recorded as an observation and not as a defect.

Nor is the number an open-file count on Linux, where the watch is an inotify watch rather than a
descriptor.

It is this process's watch and not the machine's, which is stated in the tool's own doc rather
than solved: six servers each report their own holding, and a user who wants the total still
adds them up. What the field buys is that the holding is visible at all, before the table fills
rather than after.

## In reserve: one watch for the tree

Step 2 still costs one path per file — a watch of n8n holds 17,182 — so several servers on a
large repository can still fill the file table. The reserve option is one watch for the whole
tree, and the spike that would open it has largely been run, against a library rather than
`fs.watch` directly.

**`@parcel/watcher` 2.6.0**, which grepmax runs in production, holds **one** open file for a
whole tree where mast's chokidar watch holds one per file. `spikes/s4-parcel/probe.mjs`, `lsof`
against the process, with no ignore patterns at all — an upper bound, since mast's rule would
prune subtrees and this prunes none:

| tree | files | dirs | mast's watch (chokidar) | `@parcel/watcher` |
|---|---|---|---|---|
| nest | 2,228 | 678 | 1,334 open files; 1,965 paths; 15.6 s to ready | **1** open file; 2.1 s |
| n8n | 32,760 | 7,154 | 17,182 OS watches; 9.2 min to ready | **1** open file; 2.6 s |

The nest column reproduces `s1-open-files`' own figure for that tree exactly — 1,334 regular
files, none of them directories — which is the cross-check that the two instruments agree.

**What it delivers** (`spikes/s4-parcel/delivery.mjs`, on a scratch tree): a create, a change, a
delete, a rename as create + delete, and a directory two deep as create for the directory, the
subdirectory and the file. Every one arrives.

**What it filters**: the `ignore` option works for a directory path — the whole subtree goes
quiet — for a file path, for a glob over relative paths, and for an absolute path, which is what
its README says. One anomaly, unverified: a RegExp suppressed a name at the root and not the
same name one directory down. It does not bear on the decision, because a recursive watch can
only prune at a *directory*: nothing finer than a subtree can be filtered before the event
arrives, and mast's rule is a predicate over a path *and its entry type*, which globs cannot
express in any case. **mast would keep filtering every event itself**, as it already does and as
chokidar's ignore never spared it either.

An earlier run of this measurement recorded the opposite — that only a directory path had any
effect — and that was wrong. The tree was passed to the watcher through `/var`, a symlink to
`/private/var`, and the patterns were compared against paths spelled the other way. The fixture
root is realpath'd now, and the anomaly above is what survived three runs. The same symlink
produced a defect and a near-miss elsewhere the same day (D279).

### Two workarounds this would remove, and one it would not

Measured on the same probe, 2026-10-17:

- **`unsubscribe` costs 4 ms on nest**, and 2 ms on n8n. `close()` on a chokidar watch of nest
  costs 23 to 59 s (D161), which is why `WatchHandle.stop()` exists and why `mast serve` ends by
  `process.exit` with the OS watches deliberately left open. With a backend whose close is free,
  `stop()` and `close()` collapse into one method and the reason for that whole path goes with
  it. The measured cost of leaving watches open — a process that cannot exit — is not paid here.
- **A symlinked directory is not watched at all.** Changes to eight files behind a link to a
  directory outside the root produced no event, and neither did a new file created through it,
  where chokidar follows the link, watches what it finds and holds a descriptor per file (D160,
  nine open files for one indexed file). mast's per-path `lstat` in `isIgnored` exists to blunt
  that; with a backend that does not follow links it may be removable — which is a change to a
  guard, so it needs its own measurement before it goes, not this one's word.
- **What it would not remove**: `getWatched()`. chokidar answers "which paths am I watching",
  and that answer is what `findUnwatchedEntries` reconciles against (D067) and what
  `watchedPathCount` reports (S-7). `@parcel/watcher` has no such call — it hands back events and
  nothing else — so the reconciliation pass needs a new mechanism, and that is the design work
  this swap really is. Parcel's own `writeSnapshot` / `getEventsSince` pair is the obvious
  candidate and is not the same thing; it is measured next, or it is not adopted.

### Linux, measured in a container

`spikes/s4-parcel/linux-probe.mjs`, a `node:24-slim` container, a tree generated inside it, and
`/proc/self/fdinfo` rather than `lsof`: every inotify watch is one `inotify wd:` line on the
instance's fd, so the lines count watches. Inotify is not recursive, and that is the whole
difference.

A tree of 32,760 files in 7,204 directories:

| watcher | inotify watches | instances | open files | ready |
|---|---|---|---|---|
| chokidar@5 | **39,965** (files + directories) | 1 | 1 | 2,039 ms |
| `@parcel/watcher` 2.6.0 | **7,205** (directories) | 1 | 5 | 202 ms |

**D158 is a macOS phenomenon.** On Linux neither watcher holds a descriptor per file, so the
resource that runs out is not the file table but the *watch ceiling*,
`fs.inotify.max_user_watches` — one watch per file for chokidar against one per directory for
parcel, which is parcel's headroom. The limits inside this container are the Docker Desktop VM's,
`max_user_watches` 1,048,576 and `max_user_instances` 8,192; a desktop kernel is commonly 8,192
on older systems and 65,536 on many current ones, and against the 65,536 a 32,760-file tree wants
39,965 watches from chokidar and 7,205 from parcel. The operator's question is `sysctl
fs.inotify.max_user_watches`, and on a machine that has never raised it, the tree mast is
watching is what decides.

Exceeding it fails with `ENOSPC` — a watch ceiling, not a descriptor — and mast's degradation
path is written generically: it catches any watcher error, warns, and serves on without a watch,
naming EMFILE only as an example. Whether an `ENOSPC` reaches that path is **untested here**,
because lowering the ceiling means writing to the shared VM's kernel, which this measurement did
not do.

**Still not measured**: whether the single file macOS holds is the FSEvents client's; behaviour
under load, which is the next section's subject; and any of this on a kernel whose limits differ
from this VM's.

## A gap the watcher cannot see, and what grepmax does about it

mast's own doc for `StartWatchModeOptions` says what its readiness signal does not mean:
"nothing here proves liveness. Each directory has its own OS watch, so a sentinel file would
prove one directory only." grepmax has built the missing half, and it is the reason to read their
source rather than their README: `src/lib/daemon/watcher-manager.ts` detects an FSEvents gap
(`isFSEventsGap`, `FSEvents_GAP_SCAN_INTERVAL_MS`), falls back to polling, and tries periodically
to "climb back to native FSEvents" after the kernel refuses — which their comment attributes to
"FSEvents slots stuck after a prior `kill -9`". Read from their source, not measured here, and
not a work item: a different problem from the descriptor cost, and a larger one than a swap.
