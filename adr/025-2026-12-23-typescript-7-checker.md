# ADR 025 — TypeScript 7 behind `--checker`

**Status:** accepted 2026-12-23, by the user. Targets release 1.0.0.

**Date:** 2026-12-23. The case for it is in `proposals/typescript-7/PROPOSAL.md`; the spike is
`proposals/lazy-worktree-freshness/spikes/s12-typescript-7/`.

## Context

`mast index --checker` asked TypeScript 5, a library in mast's own process, what each unresolved call
refers to. TypeScript 7 is the compiler rewritten as a native program, and 7.1 has an API for tools. mast's
default index does not use a compiler, and this does not change that.

## Decided

1. **The pass asks TypeScript 7.1.2, pinned exactly**, as the runtime dependency `typescript-native`
   (`npm:typescript@7.1.2`). The API is new, and whether it changes between minor versions is not known.
2. **Users install only 7.** TypeScript 5 is a development dependency: the linter accepts nothing newer
   than 6.0, and three tests and the graph scorecard use its API. There is no fallback to 5 at run time,
   because two engines can answer differently.
3. **The scorecard stays on 5.** Judged by the engine that wrote it, the graph would agree with itself.
4. **Only `src/graph/ts-projects.ts` imports the compiler, and only the pass imports that**, when it runs.
   Where there is no build for the platform, `--checker` says so and exits 1 with the index already made,
   and `mast index` works. `hook-import-graph.test.ts` pins the import.
5. **A config that lists no `types` gets every `@types` package**, as under TypeScript 5. TypeScript 6 changed
   that default to none, and a project written before would lose its globals.
6. **Nothing in the project is run.** The API's `runExternalCode` option stays off.

## Measured

The same index judged by both engines, one after the other, on one machine.

| | mast | nest | n8n |
|---|---|---|---|
| Verdicts compared | 5,252 | 33,981 | 379,938 |
| Different | 0 | 0 | 957, explained below |
| Time, 5 then 7 | 4.3 s, 3.8 s | 37 s, 10.7 s | 94 and 103 s, 41 and 44 s |
| Of that, in the compiler | | 26 s, 4.3 s | 58 and 64 s, 9.3 and 8.7 s |
| Peak memory with the compiler's process | 369 MB, 251 MB | 449 MB, 304 MB | 1,541 MB, 1,171 MB |

The machine was busy throughout. The n8n times are of two alternating rounds; the others are single runs.
The n8n memory was taken before the change of rule below. None of the three had its packages
installed. mast's own checkout, which has, gave 5,752 verdicts, all the same, in 9.5 s and 2.9 s.

The 957 on n8n:

- **915 were unresolved and now have an answer**, 905 "another declaration" and 10 "the one asked about".
  The ones read are built-ins (`Number.isInteger`, `Map.get`) and imports that TypeScript 5 could not find under the
  defaults it falls back to when a config extends a package that is not installed. 7 has later defaults.
- **37 were dismissed and are now confirmed, and 4 went from an answer to review.** That is a defect of the pass
  and not of either engine: it read a name's first declaration only. The 37 are calls of one overloaded
  function. The 4 are two calls on a value of either of two classes, given to one class and hidden from the
  other (D332).
- **1 confirmed call is left to review**, because its file has no row to be the caller (D333).

## Consequences

- `peak_rss_mb` on the summary line is mast's own process and says so. The compiler's is not in it.
- An install is about 11 MB larger on macOS arm64: 34 MB for 7 with its program, 23 MB for 5.
- The rest of the pass's time, 32 to 36 s of 41 to 44 on n8n, is mast's own database work.
- **The pass adds few links, and the engine is not why.** It asks only about potential matches, and for a method
  `C.m` those are the places where `C` and `m` stand side by side, which most calls of `m` do not. On n8n it
  confirms 1,645 calls and adds 158 links. Asking about every call is step 2 of the proposal.

## Not decided

Step 2, filling in links in the background. It has a spike of its own to come and is no condition of 1.0.0. If it is not
built, R-11, R-12, R-14 and R-16 of the 0.6.0 tracker are open again.

## Not measured

Linux and Windows; a large project with its packages installed; vscode through the pass itself.
