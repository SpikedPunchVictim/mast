# ADR 024 — tasks

The working list for `adr/024-2026-12-22-lazy-worktree-freshness.md` and what was found beside it.
Status is one of: done, in progress, next, waiting for approval, open. Update a row in the commit
that changes it.

## In the agreed order

| # | Task | Done when | Status |
|---|---|---|---|
| T-1 | A file replaced under an older mtime is indexed (D323) | Red test, fix, gate | done 2026-12-22 |
| T-2 | Why a seeded vscode index differed from a full one (D324) | Cause found, red test, fix, gate | done 2026-12-22 |
| T-3 | Time a full vscode index with nothing else running, against the 2 minutes on record | A number in `spikes/`, and a ledger row if it is a regression | next |
| T-4 | The user approves or amends ADR 024's "Proposed" and "To settle before 1.0.0" | ADR status is "accepted" | next |

## After approval

| # | Task | Done when | Status |
|---|---|---|---|
| T-5 | Faster catch-up: do not parse unchanged files again to resolve their calls; shared parse cache | n8n and vscode catch-up measured before and after; graph identical to a full index | waiting for approval |
| T-6 | Content hash per file and ctime (closes what D323 left open) | An edit that keeps its exact mtime is seen | waiting for approval |
| T-7 | Seed a new worktree's index from the main checkout's | Graph identical to a full index on three repositories | waiting for approval |
| T-8 | `root` on the read tools and `mast_status` | Two worktrees through one server never see each other's edits; a foreign root is refused | waiting for approval |
| T-9 | Freshness at query time; the watch default | An edit is visible on the next call with no watcher open | waiting for approval |
| T-10 | The `.gitignore` option, off by default (D068, DC-2) | Off: today's walk, unchanged. On: ignored files are absent | waiting for approval |
| T-11 | Acceptance run: 20 worktrees, one server | Watcher handles 0; idle CPU, memory and latency recorded | waiting for approval |

## Found on the way

| # | Task | Status |
|---|---|---|
| T-12 | README "Startup Ladder" says 11 MCP tools; 13 are registered | open |
| T-13 | README "Concurrency Model" omits the writer lease (ADR 021) and says a query-time refresh takes `structure.lock` | open |
| T-14 | Resolver items still open in the 0.6.0 tracker (R-11 to R-16): in 1.0.0 or not | open, needs a decision |
| T-15 | With no parameter list of its own, a scope's deferred callback drops the parameters of the functions around it: `enclosingParams` stops at the first ancestor (read in the code, not reproduced) | open |
