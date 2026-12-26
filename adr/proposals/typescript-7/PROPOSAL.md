# typescript-7: move `mast index --checker` to TypeScript 7

**Status:** proposal, 2026-12-23. No product code is changed. The user asked for it on 2026-12-23, to
be decided for 1.0.0. Three decisions are asked for at the end. No ADR yet.

**The short answer.** Do it in two steps. Step 1 puts TypeScript 7 behind the `--checker` pass that
exists and takes TypeScript 5 out of what users install. Step 2, only if step 1 measures well, lets the
pass store every call the compiler can place, in the background, for one checkout at a time. Neither
changes the default: tree-sitter and mast's own resolver still build every index.

## What was looked for first

- **ADR 020:** the heuristic resolver is the default; better no edge than a wrong one. Kept.
- **ADR 020 and `checker-widening/PROPOSAL.md` (2026-10-09):** storing every call pair the compiler has
  was weighed and not built. The reasons were wrong callers written by the pass (D154, D155), n8n not
  finishing (D153), and 240 s summed over n8n's projects. The defects are fixed. The cost is what
  TypeScript 7 changes, so the question is open again on new evidence.
- **`eval/spikes/checker-edges/REPORT.md`:** every program held at once took 2.45 GB on 762 files, hence
  one program at a time. Kept: s12 found the same of worktrees.
- **`FINDINGS.md` §1 and §3:** nothing on the compiler; no dead hypothesis is proposed again.

## What is measured

TypeScript 7.1.2 against 5.9.3. Single runs on a machine doing other work, so times are not a
benchmark. The instruments are in `../lazy-worktree-freshness/spikes/s12-typescript-7/`.

| | TypeScript 5 | TypeScript 7 |
|---|---|---|
| Call pairs, vscode | 330,195 | 330,199; 224 and 228 differ |
| Call pairs, n8n `packages/cli` | 23,908 | 23,908; 3 and 3 differ |
| vscode: load and every call | 81 s, 4.3 GB | 91 s, 2.9 GB |
| vscode: load again after one edit | 55.7 s | 0.11 s |
| All of n8n's packages as one program, 13,384 files | not run | 30 s, 2.0 GB |
| Build mast | 3.9 s | 0.3 s, all JavaScript files identical |
| Unpacked size, macOS arm64 | 23.6 MB | 34.5 MB |

- For scale, and **not a like-for-like comparison:** today's `--checker` took 376 s on n8n (the D153 row).
  It also gathers candidates and writes, which the 30 s does not.
- mast lacks 4.6% (n8n cli) and 8.6% (vscode) of the pairs TypeScript 7 has.
- About 1 GB for each worktree held at once, so one checkout at a time.
- A half-written file, old module settings and a missing `node_modules` did not stop it.
- The built `.d.ts` files differ in three files; in the two read, only in the order of members.

## Step 1: the engine

`checker-resolver.ts` already reaches the compiler through two interfaces, `TsProjectResolver` and
`TsProjectHandle`. The work is a second implementation of those, for finding projects and for
`classify`. Candidates, ownership of files, locking and what is written stay as they are.

- **Packages.** `typescript-eslint` 8.77.0 takes TypeScript below 6.1, so the two versions must live side
  by side here. The runtime dependency is 7 under an alias (`npm:typescript@7.1.2`, pinned exactly) and
  `typescript` 5 becomes a development dependency, for lint, the tests that use its API, and the scorecard.
- **The scorecard stays on 5.** It judges what mast stores; judged by the engine that wrote it, it would
  agree with itself.
- **Platforms.** 7 is a program per platform. Where there is none, `--checker` must say so and exit
  non-zero, and `mast index` without it must be unaffected. The import stays out of the default path.
- **Nothing in the project is run.** The API's `runExternalCode` option stays off.

**Accepted when,** on this repository, nest and n8n: every verdict of the old engine is the same or the
difference is read at the source and explained; none of the scorecards has a newly wrong pair; time and
peak memory, compiler process included, are no worse than the old engine's in a paired run.

**Killed when** asking one candidate at a time across the two processes is slower than the old engine and
batching does not mend it.

## Step 2: store every call, in the background

Not designed here beyond what step 1 must leave room for. It needs answers that nothing measured gives:

- Any indexing run removes the whole pass's results today, because they are a snapshot of one tree. In
  the background that would discard them at every edit. The 0.1 s reload makes asking again possible;
  which files to ask about again is the question.
- Pairs mast has and TypeScript 7 lacks (191 on n8n cli, 2,752 on vscode) must be explained before
  either side overrules the other.
- Where the process lives, when it stops, and how it yields to a question.

It would do the work of R-11, R-12, R-14 and R-16, which the user agreed on 2026-12-23 to skip. If step 2 is
not built, those four are open again.

## Not measured

A project with its packages installed; Linux and Windows; memory of the existing pass on 7; and whether
the API changes between minor versions, which is why the version is pinned.

## Decisions

1. Build step 1 for 1.0.0?
2. Ship 7 only, with 5 for development, or keep 5 as a fallback? Proposed: 7 only. A fallback is a second
   engine to test, and two engines can answer differently.
3. Step 2 by its own spike after step 1, and not a condition of 1.0.0?

**Decided 2026-12-23, by the user:** yes to 1; 7 only, with 5 for development; and 3 as proposed. Recorded, with the
acceptance run, in `../../025-2026-12-23-typescript-7-checker.md`.
