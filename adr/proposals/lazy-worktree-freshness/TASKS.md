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
| T-5b | Parse cache keyed by content hash, shared by worktrees: the 14.6 s spent parsing unchanged files. It is M4 of `incremental-graph-correctness`, held there until its worst case mattered | An unchanged file is not parsed to resolve its calls | next |
| T-5c | Fewer files resolved again: 1,964 are, 21 end up different | The same graph from a smaller set | open, needs a spike |
| T-5d | Compile each SQL text once: 519,182 queries, 4.7 s of `prepare` | Catch-up and full index measured | open |
| T-5e | One commit for several files in a full index (19.7 s on n8n); no help to catch-up | A failed file still loses only itself | open |
| T-6 | Content hash per file and ctime (closes what D323 left open) | An edit that keeps its exact mtime is seen | open |
| T-7 | Seed a new worktree's index from the main checkout's | Graph identical to a full index on three repositories | open |
| T-8 | `root` on the read tools and `mast_status` | Two worktrees through one server never see each other's edits; a foreign root is refused | open |
| T-9 | Freshness at query time; the watch default. Needs a catch-up limit agreed first | An edit is visible on the next call with no watcher open | open |
| T-10 | `respect_gitignore`, default `false` (D068, DC-2) | Off: today's walk, unchanged. On: ignored files are absent | open |
| T-11 | Acceptance run: 20 worktrees, one server | Watcher handles 0; idle CPU, memory and latency recorded | open |

## Found on the way

| # | Task | Status |
|---|---|---|
| T-12 | README "Startup Ladder" says 11 MCP tools; 13 are registered | open |
| T-13 | README "Concurrency Model" omits the writer lease (ADR 021) and says a query-time refresh takes `structure.lock` | open |
| T-14 | Resolver items still open in the 0.6.0 tracker (R-11 to R-16): in 1.0.0 or not | open, needs a decision |
| T-15 | With no parameter list of its own, a scope's deferred callback drops the parameters of the functions around it: `enclosingParams` stops at the first ancestor (read in the code, not reproduced) | open |
