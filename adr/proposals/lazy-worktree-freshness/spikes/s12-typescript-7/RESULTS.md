# s12 — TypeScript 7 as the engine behind `--checker` (T-16)

2026-12-23. TypeScript 7.1.2 through its synchronous API, against 5.9.3, the version mast ships.
`engine.mjs` asks one engine what each call and `new` refers to; `compare.mjs` compares the answers
with each other and with mast's stored call links. n8n is `packages/cli/src`, 1,703 files; vscode is
`src/vs`, 8,289 files. Neither had `node_modules`. No product code was written.

**Verdict: go to a proposal, for one worktree at a time and in the background. Not a default, and
not for 1.0.0.** Whether to write that proposal is the user's decision.

## Accuracy

| | n8n cli | vscode |
|---|---|---|
| Call pairs, TypeScript 5 | 23,908 | 330,195 |
| Call pairs, TypeScript 7 | 23,908 | 330,199 |
| In one and not the other | 3 and 3 | 224 and 228 |
| TypeScript 7 has, mast lacks | 1,097 (4.6%) | 28,275 (8.6%) |
| mast has, TypeScript 7 lacks | 191 | 2,752 |

The samples read of the first difference are values that may be one of several classes, where each
engine names a different one. The last row is not a count of mast's errors: this script names fewer
kinds of declaration than mast does (a call through a property, for one). `graph-scorecard.mjs` is
the judge of that, and was not run with TypeScript 7.

## Cost

| | n8n cli, 5 | n8n cli, 7 | vscode, 5 | vscode, 7 |
|---|---|---|---|---|
| Load | 1.4 to 1.5 s | 0.2 to 0.5 s | 8.3 s | 2.4 s |
| Every call | 3.4 to 3.5 s | 2.2 to 2.7 s | 72.7 s | 88.4 s |
| Load again after one edit | 1.7 to 2.0 s | under 0.01 s | 55.7 s | 0.11 s |
| Ask about the edited file | under 0.01 s | under 0.01 s | 0.15 s | 0.01 s |
| Most memory, sampled | 1.9 to 2.1 GB | 1.2 to 1.3 GB | 4.3 GB | 2.9 GB |

One run each on vscode, with other programs running. The gain is in loading and in edits; asking
about every call is not faster on vscode. The compiler is a second process, and each answer is sent
between the two.

## Worktrees

One TypeScript 7 process with the cli package of several worktrees (`worktrees.mjs`) grew by nearly
1 GB for each: 3.3 GB after 40 s, 8.8 GB after 150 s, before it had finished the tenth. Stopped there.
These are from macOS's `footprint`; the resident sizes the script prints are too low, since macOS
compresses memory that is not in use. An earlier run that kept every snapshot ran out of memory in
the Node process as well. **20 worktrees do not fit; one at a time does.**

## Bad conditions

- **No `node_modules`:** all of the above. Packages of the workspace were pointed at their sources
  by the script, as `graph-scorecard.mjs --workspace-src` does.
- **A file cut in half and left mid-call:** no crash; that file gave 21 of its 61 pairs.
- **Old settings** (`moduleResolution: node`, `module: commonjs`, `baseUrl`, target ES2021): accepted
  through the API without an error, and the pairs were the same 23,908 as with current settings. No
  translation was needed here. Only this package was tried, and `target: es5` only on two files.

## Not measured

A package with its `node_modules` installed; other platforms; and links written into a real index.

## Added 2026-12-23: all of n8n, and building mast

- All of n8n's packages as one program (`n8n-all.json`, `n8n-all.out.txt`): 13,384 files, 280,188 calls, 3.2 s to
  load, 26.4 s to ask, 2.0 GB at most for both processes. This file first said that today's `--checker` runs
  out of memory on n8n. It did until D153 was fixed.
- `tsc` of 7.1.2 builds mast in 0.3 s against 3.9 s. Every JavaScript file is identical; three `.d.ts` files and
  the source maps are not.
