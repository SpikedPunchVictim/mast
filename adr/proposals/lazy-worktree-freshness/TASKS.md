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
| T-5 | Faster catch-up, in the parts below | n8n and vscode catch-up measured before and after; graph identical to a full index | in progress: n8n 61.5 s to 23.7 s, vscode 435 s (with other work running) to 157 s; both graphs identical to a full catch-up |
| T-5a | Extraction reads each node once (D325) | Output identical, reads pinned | done 2026-12-22 |
| T-5b | Extract in worker threads, at most four for the whole server (approved 2026-12-22 in place of the parse cache, which stays in reserve) | Index and catch-up store the same graph as one thread; one edited file starts no thread | done 2026-12-22 (`spikes/s06-changed-files/RESULTS.md`) |
| T-5c | Let the query pick the files: resolve the waiting files that name `X`, answer, and do the rest in the background | A callers answer equals the full catch-up's on n8n and vscode; no answer given from files still waiting without saying so | done 2026-12-23, commit 88af935. On vscode with 2,099 files waiting, 0 of 38 answers wrong without saying so (s07). The 0.7 s limit is overshot, median 2.4 s there: a batch always finishes |
| T-5f | When a file is re-written, keep what unchanged files store about it: types and parents (D326) | No stored type or parent is lost by a re-write; graph identical to a full catch-up | done 2026-12-22 |
| T-5g | Index the changed files faster: 13.5 s for 251 on n8n, 35.6 s for 108 on vscode | The first query in a worktree 50 commits back answers in under 10 s on n8n | n8n meets it for this step alone: 7.1 and 8.5 s. Open for vscode: 26.2 s, of which linking is 14.0 s and writing 8.7 s |
| T-5d | Compile each SQL text once | Changed-files step measured, graph identical | done 2026-12-22: about 13.0 s, from 13.9 and 16.1 s in the paired runs on n8n. The full catch-up and full index are not measured yet |
| T-5e | One commit for several files in a full index (19.7 s on n8n); no help to catch-up | A failed file still loses only itself | open, for the standalone `mast index` only. Not for a run inside a server: while one transaction holds many files, a refresh by a question in the same process waits on the event loop the writer needs, so it can only time out (the F11 note on `populateFile`). In a first run after seeding, 373 commits took 2.3 of 20 s |
| T-6 | Content hash per file and ctime (closes what D323 left open) | An edit that keeps its exact mtime is seen | done 2026-12-23, commit f6dbe06 |
| T-7 | Seed a new worktree's index from the main checkout's | Graph identical to a full index on three repositories | done 2026-12-23, commit f6dbe06 (D328, D329 found on the way). Identical to a full index on n8n, 470,635 lines; on vscode, 1,669,276 lines (s10) |
| T-8 | `root` on the read tools and `mast_status` | Two worktrees through one server never see each other's edits; a foreign root is refused | built 2026-12-23 |
| T-9 | Freshness at query time; the watch default. Limits agreed 2026-12-22: under 1 s after one edit, under 10 s for a worktree 50 commits back | An edit is visible on the next call with no watcher open | mechanism built 2026-12-23 (`mast serve --no-watch`); search, exports and the skeleton answer before linking (s09). A prepared n8n worktree meets the 10 s limit (T-17); after one edit 19 of 20 questions took under 1 s, medians 0.67 and 0.71 s (s11). **Off by default in git repositories since 2026-12-23**, approved by the user; a question asked before a new worktree is prepared can still be refused on n8n |
| T-10 | `respect_gitignore`, default `false` (D068, DC-2) | Off: today's walk, unchanged. On: ignored files are absent | built 2026-12-23 |
| T-11 | Acceptance run: 20 worktrees, one server | Watcher handles 0; idle CPU, memory and latency recorded | recorded 2026-12-23 on this repository (s08): 0 watchers, about 0% idle CPU, 37 MB, 0 of 40 wrong; 3 of 20 first questions refused after 10 s. Again on 96d82b0: 0 of 20 refused, median 2.3 s, idle CPU about 0.1% once 70 s of preparing is over. n8n after one edit, `benchmark-2026-12-23`: median 0.61 s, slowest of 10 0.76 s, inside the 1 s limit |

## Found on the way

| # | Task | Status |
|---|---|---|
| T-12 | README "Startup Ladder" says 11 MCP tools; 13 are registered | done 2026-12-23, commit 88af935 |
| T-13 | README "Concurrency Model" omits the writer lease (ADR 021) and says a query-time refresh takes `structure.lock` | done 2026-12-23, commit 88af935 |
| T-14 | Resolver items still open in the 0.6.0 tracker (R-11 to R-16): in 1.0.0 or not | decided 2026-12-23: R-15 and the local-class part of R-13 in 1.0.0; R-11, R-12, R-14 and R-16 skipped in favour of TypeScript 7 |
| T-15 | With no parameter list of its own, a scope's deferred callback drops the parameters of the functions around it: `enclosingParams` stops at the first ancestor | done 2026-12-23: reproduced and fixed (D330) |
| T-16 | Spike: TypeScript 7's native compiler as the engine behind `--checker`, in place of the TypeScript 5 one. On n8n and vscode: links gained and wrong against today's scorecard, time, peak memory, what one edit costs, and whether 1, 5 and 20 worktrees fit. Also with no `node_modules`, and on projects whose settings TypeScript 7 no longer accepts (n8n has 10 `moduleResolution: node`) | **built behind `--checker` the same day, ADR 025.** Spike done 2026-12-23 (s12): agrees with TypeScript 5 on 99.9% of vscode's call pairs, takes an edit in 0.1 s, has 4.6% (n8n cli) and 8.6% (vscode) more pairs than mast; 20 worktrees do not fit in memory, one at a time does. Proposal written at the user's request: `../typescript-7/PROPOSAL.md`, to be decided for 1.0.0 |
| T-17 | Prepare recently used worktrees in the background with `--no-watch` (approved 2026-12-23) | done 2026-12-23, commit ff15cd6 (s10): first questions on n8n 1.1 and 0.9 s, refused after 10 s before; graph identical to a full index. The three-day cut-off is a guess |
| T-18 | `phase-timing.test.ts` "accounts for essentially all of durationMs" failed once in a loaded gate (42 of 60 ms accounted for, 48 needed), then 0 of 12 alone, with and without that change | done 2026-12-23: 300 files in place of 12, so one short pause is a small share of the run |
| T-19 | A search right after an edit waits for the linking of the edit before it: 7.2 s in `benchmark-2026-12-23`, the edit after `resources.ts` on vscode. Traced: files written 0.7 to 1.3 s into a round, round done at 4.5 to 7.6 s. With the index in memory the linking took 3.4 s: 2.1 s waiting for threads to re-parse 27 unchanged files that re-export, 0.6 s SQL. A question that needs only files now stops the linking, which the next round finishes; what importers saw before the first write is handed on in memory, and without it (process ended) the run after looks at every importer (D335) | done 2026-12-23. The pair `resources.ts`, `agentService.ts`, twice each from a clean index: second search 7.4 and 7.3 s before, 1.1 and 1.6 s after; ten edits, slowest 7.0 to 1.6 s. A callers question straight after: 2.5 and 3.1 s before, 8.6 and 9.2 s after, the same work moved. The graph afterwards equals the one before the edits: 500,654 edges, 128,838 imports, 104 star rows, 194,962 symbols. A round a callers question waits for is not interrupted. Not measured on n8n. Pinned by `stopped-while-linking.test.ts`, which stops at every step |
| T-20 | Keep the parsed records of unchanged re-exporting files between edits, so "who calls this?" straight after one is faster | done 2026-12-23. The cache (4 MB of source, by content hash, emptied when a file is added or deleted) takes the re-read of 13 files from 0.96 s to nothing; answers to the second and third edit of `agentService.ts` on vscode averaged 7.4 s without it and 5.9 s with it, four each. Tracing why times swung found more: background linking took the lock ahead of the question (D336). A question now holds its turn until it is answered, a background slice stops when one arrives, and a batch is bounded by size, smallest first, unless the files asked for fit one. Files naming the symbol still unlinked in the answer: 18, 2, 18, 18, 18, 2 before; 10, 0, 0, 0, 0, 0 after, in 3.2 to 10.4 s before and 4.7 to 8.9 s after. After the pair in T-19: 9.9 and 10.4 s, from 9.3. What is left is mostly the round itself, about 3 to 4.5 s. Not measured on n8n |
