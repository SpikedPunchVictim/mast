# ADR 024 — tasks

The working list for `adr/024-2026-12-22-lazy-worktree-freshness.md` and what was found beside it.
Status is one of: done, in progress, next, waiting for approval, open. Update a row in the commit
that changes it.

## In the agreed order

| # | Task | Done when | Status |
|---|---|---|---|
| T-1 | A file replaced under an older mtime is indexed (D323) | Red test, fix, gate | done 2026-12-22 |
| T-2 | Why a seeded vscode index differed from a full one (D324) | Cause found, red test, fix, gate | done 2026-12-22 |
| T-3 | Time a full vscode index with nothing else running, against the 2 minutes on record | A number in `spikes/`, and a ledger row if it is a regression | done 2026-12-22: 703 s, a regression since 0.5.0 (D325); 572 s after the fix |
| T-4 | The user approves or amends ADR 024 | ADR status is "accepted" | done 2026-12-22 |

## Approved 2026-12-22

| # | Task | Done when | Status |
|---|---|---|---|
| T-5 | Faster catch-up, in the parts below | n8n and vscode catch-up measured before and after; graph identical to a full index | in progress: n8n 61.5 s to 47.7 s |
| T-5a | Extraction reads each node once (D325) | Output identical, reads pinned | done 2026-12-22 |
| T-5b | Parse cache keyed by content hash, shared by worktrees: the 14.6 s spent parsing unchanged files. It is M4 of `incremental-graph-correctness`, held there until its worst case mattered | An unchanged file is not parsed to resolve its calls | waiting for approval: ADR 024 proposes worker threads in its place, see "Proposed, not approved" |
| T-5c | Let the query pick the files: resolve the waiting files that name `X`, answer, and do the rest in the background | A callers answer equals the full catch-up's on n8n and vscode; no answer given from files still waiting without saying so | spike done: 40 of 40 on n8n, 31 of 31 on vscode, no link broken (`spikes/s05-query-scope/RESULTS.md`). To build next; names in over 100 files need T-5b |
| T-5f | When a file is re-written, keep what unchanged files store about it: types and parents (D326) | No stored type or parent is lost by a re-write; graph identical to a full catch-up | done 2026-12-22 |
| T-5g | Index the changed files faster: 13.5 s for 251 on n8n, 35.6 s for 108 on vscode | The first query in a worktree 50 commits back answers in under 10 s on n8n | in progress: 13.0 s on n8n after T-5d. A longer checkpoint interval was tried and gains nothing (`spikes/s06-changed-files/RESULTS.md`) |
| T-5d | Compile each SQL text once | Changed-files step measured, graph identical | done 2026-12-22: about 13.0 s, from 13.9 and 16.1 s in the paired runs on n8n. The full catch-up and full index are not measured yet |
| T-5e | One commit for several files in a full index (19.7 s on n8n); no help to catch-up | A failed file still loses only itself | open |
| T-6 | Content hash per file and ctime (closes what D323 left open) | An edit that keeps its exact mtime is seen | open |
| T-7 | Seed a new worktree's index from the main checkout's | Graph identical to a full index on three repositories | open |
| T-8 | `root` on the read tools and `mast_status` | Two worktrees through one server never see each other's edits; a foreign root is refused | open |
| T-9 | Freshness at query time; the watch default. Limits agreed 2026-12-22: under 1 s after one edit, under 10 s for a worktree 50 commits back | An edit is visible on the next call with no watcher open | open |
| T-10 | `respect_gitignore`, default `false` (D068, DC-2) | Off: today's walk, unchanged. On: ignored files are absent | open |
| T-11 | Acceptance run: 20 worktrees, one server | Watcher handles 0; idle CPU, memory and latency recorded | open |

## Found on the way

| # | Task | Status |
|---|---|---|
| T-12 | README "Startup Ladder" says 11 MCP tools; 13 are registered | open |
| T-13 | README "Concurrency Model" omits the writer lease (ADR 021) and says a query-time refresh takes `structure.lock` | open |
| T-14 | Resolver items still open in the 0.6.0 tracker (R-11 to R-16): in 1.0.0 or not | open, needs a decision |
| T-15 | With no parameter list of its own, a scope's deferred callback drops the parameters of the functions around it: `enclosingParams` stops at the first ancestor (read in the code, not reproduced) | open |
