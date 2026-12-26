# watcher-descriptors — eval manifest

**Record:** [`PROPOSAL.md`](PROPOSAL.md). Ledger row D158.

Nothing here writes into `eval/results/` or into the project it watches.

## s4 — the reserve option, measured (`spikes/s4-parcel/`)

| File | What it is |
|---|---|
| `probe.mjs <root> mast\|parcel <label>`, `probe.mast.nest.out.txt`, `probe.mast.n8n.out.txt` | The open files a watch holds, by `lsof` type. **From ADR 023 stage 3 the `mast` arm measures the shipped watcher** and `chokidar` is refused, not ignored: the dependency is gone and accepting the word would label a parcel run as chokidar |
| `delivery.mjs` | What a `@parcel/watcher` subscription delivers — create, change, delete, rename, a directory two deep — and what its `ignore` option suppresses, per form of pattern. Scratch tree only |
| `stage1.mjs <root> <label>` | The reconciliation question: a file written before, during, at, and after `subscribe` — which of them reaches the callback — and a `writeSnapshot`/`getEventsSince` round trip against a plain walk |
| `gap.mjs <root> [fresh]` | The same question for a freshly written tree: the create burst and the dropped-event errors a subscription answers with, and whether they reach the callback |
| `aged.mjs <age seconds> <files>` | The replay burst and the dropped-event errors against a tree aged by a known interval — one age per process, so a previous subscription cannot suppress them |
| `snapshot.mjs <root>` | The snapshot route on macOS: snapshot, change one file each way, ask what changed since. The snapshot is the event-id bookmark |
| `snap-linux.mjs [files]` | The same route on Linux, in a container, where the snapshot is the traversal — measured against a plain recursive readdir |
| `linux-probe.mjs` | The same comparison on Linux, in a container: inotify watches, instances and open files read from `/proc/self/fdinfo`, on a tree generated inside the container. The run recipe is in its header |
| `prune-map.mjs` | Which `ignore` entries prune a directory subtree and which leave the files under it watched. Ten probes over six shapes, one write to each per probe: no ignore (control), `**/node_modules`, `**/node_modules/**`, a bare `node_modules`, an absolute path, the absolute state directory, `**/*.png`, `**/.git`, a RegExp, and a RegExp carrying a flag (which throws rather than matching). Prints delivered, missed and the fraction, where the control row's numerator exceeds six because the setup burst is replayed too — read the `MISSED` list, not the fraction. Stage 2 |
| `catchup.mjs` | Whether the D067 window is recoverable from the snapshot pair: snapshot, write, subscribe, write — then what the subscription delivered against what `getEventsSince` reports. Stage 2 |
| `path-spelling.mjs` | What spelling a subscription reports paths in, subscribed with `/var/…` and with `/private/var/…`. The instrument for D282 |

Both need `@parcel/watcher` resolvable from where they run; install it in a scratch directory and
run them from there. Results in `PROPOSAL.md` are from 2.6.0 on macOS, whose default backend is
`fs-events`.

## s3 — what a watch holds, counted in-process (`spikes/s3-in-process/`)

| File | What it is |
|---|---|
| `count.mjs <root> <label>`, `count.mast.nest.out.txt`, `count.mast.n8n.out.txt` | Starts the same watch and counts both the OS watches libuv is holding for this process and the paths the watch reports, so the two can be compared without `lsof`. Read-only against the tree; state directory in a temp dir. **On the shipped backend libuv holds 0 against 1 reported**, so `agree` is false: the number is a constant of the backend rather than an observation about the OS (ADR 023 stage 3) | Starts the same watch and counts both the OS watches libuv is holding for this process and the paths the watch reports, so the two can be compared without `lsof`. Read-only against the tree; state directory in a temp dir |

## s1 — open files (`spikes/s1-open-files/`)

| File | What it is |
|---|---|
| `count.mjs` | Starts the watch `mast serve` starts on a project root and counts the open files it holds, by `lsof` type |
| `mast-before.json`, `nest-before.json` | This repository and nest `c3bc75c97`, by the build before the change |
| `mast-after.json`, `nest-after.json` | The same, by the build with the change |
| `drive-watch.mast.out.txt` | The same eight scenarios on the shipped watcher, five runs. The variation is real: two watched-extension steps printed "no batch" once in five each, which the 1.5 s window cannot distinguish from a late delivery (D286) |
| `drive-watch.mjs`, `drive-watch.out.txt` | The built watcher driven through changes, creates and a rename in a temporary project. `node drive-watch.mjs [chokidar|parcel]`: `drive-watch.out.txt` and `drive-watch.parcel.out.txt` are the same eight scenarios answered by each backend — the eight *scenario* lines are identical, and the first two lines differ on purpose (the backend, and `watched_path_count`: 3 against 1 for the same tree), because identical scenario lines alone would not evidence which backend ran |
| `symlink-fixture.sh`, `symlink-links-not-followed.json` | A project with a link to a directory outside it, and the open files a watch of it holds when chokidar is told not to follow links (D160; not the shipped behaviour) |
| `drive-linked-root.mjs`, `drive-linked-root.out.txt` | The built watcher on a root that is a real path and on one that is a link. The output kept is of the attempt with `followSymlinks: false`; the shipped build gives batches for both |
| `drive-links.mjs`, `drive-links.out.txt` | The shipped watcher on the link fixture: which changes start a batch, and the time from start to ready with and without asking the disk about each path. **From ADR 023 stage 3 the script makes the delivery measurements only:** the timing rows measured the per-path `lstat`, which is gone, so they are a record of what the old build cost |
| `walk-links.mjs`, `walk-links.before.out.txt`, `walk-links.after.out.txt` | ADR 023 stage 3, commit 3: what the *walk* does with a link, before and after the rule moved off `isIgnoredPath`. Two arms — nothing out of scope, and the caller excluding links — and the `readdir` facts the decision turns on. Compared against `mast index` on the same fixture, which indexes 1 file |
| `drive-links.parcel.out.txt` | The delivery scenarios on the parcel build at commit 3: the same five answers as `drive-links.out.txt`, which was taken on chokidar in 2026-10-09 |
| `start-and-close.mjs`, `start-and-close.out.txt` | The time from start to ready and the time `close()` takes, repeated, with and without asking the disk about links; and the same for the build before (D161) |

## s2 — closing and leaving (`spikes/s2-close/`)

| File | What it is |
|---|---|
| `raw-fs-watch.mjs`, `raw-fs-watch.nest.out.txt` | `fs.watch` with no chokidar: the time to open and to close a watch on each of N directories and on N files of a tree |
| `exit-without-closing.mjs`, `exit-without-closing.nest.out.txt` | A process holding a watch per directory, ended by `process.exit`, by `unref()` and by `persistent: false`, timed from outside |
| `serve-exit.mjs <tree> <state dir> <mast repo> stdin\|SIGTERM\|SIGINT [rounds]` | The real `mast serve`: the time from closing its stdin, or the signal, to its exit. Writes nothing into the tree |
| `serve-exit.nest.before.out.txt`, `serve-exit.nest.after.out.txt` | nest `c3bc75c97`, the build of `26ee330` and the build with the D161 fix as committed |
| `serve-exit-early.mjs <tree> <empty state dir> <mast repo> <ms>`, `serve-exit-early.nest.out.txt` | stdin closed that long after the start, while the startup run is under way: the exit and whether the run finished. By the first version of the fix and by the one committed |
| `serve-exit-mid-batch.mjs <copy of a tree> <state dir> <mast repo>`, `serve-exit-mid-batch.out.txt` | The same with a file written first and stdin closed as the batch starts: the exit, what the state directory holds, whether the file was indexed. Writes one file into the tree |
| `serve-exit.parcel.nest.out.txt`, `serve-exit.parcel-close.nest.out.txt` | ADR 023 stage 3, commit 2: the same `serve-exit.mjs` on nest against the parcel build, with `WatchHandle.stop` still shipped and with it collapsed into `close`. Nine rounds each across stdin close, SIGTERM and SIGINT |
| `raw-fs-watch.parcel-era.nest.out.txt` | The control for the pair above, run on the same tree and day: `fs.watch` directory and file handles on nest, with no mast in the loop. Reproducible from this build — nothing mast ships is involved |
