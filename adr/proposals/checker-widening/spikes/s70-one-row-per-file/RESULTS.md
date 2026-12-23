# s70 — one hidden row for each file's top-level code (R-15)

2026-12-23. A prototype (`prototype.patch`, applied to `723533f`), not product code. It gives a file that
runs calls outside any declaration one row, `<top level>`, and stores those calls from it. The scorecard was
changed to name the same caller. Baseline: the build of `723533f`'s product code.

| Call pairs | vscode | n8n `packages/cli` |
|---|---|---|
| Stored from top-level code and right | 13,056 | 385 |
| Wrong | 68 | 0 |
| The compiler has, the prototype does not | 2,551 | see `n8n-cli.out.txt` |
| Links of other callers that came or went wrong | 0 | 0 |
| `graph.db` | 1,446.0 to 1,449.0 MB | 461.5 to 462.7 MB |

- **The 68 wrong.** 59 are in `colorize-fixtures/test-checker.ts`, 146,620 lines holding the compiler pasted three
  times; the parser reports errors in it. The other nine call a method of an interface after `hasModel()` or
  `instanceof` has narrowed it. The resolver does not follow narrowing anywhere: the baseline has 161 wrong
  pairs on three of the same methods.
- **Lacks.** 1,020 baseline pairs left `lacks` because the scorecard now names a constant's call after the file.
- **Time.** nest, four runs of each in turn, load average 22 to 27: 7.4, 7.3, 5.3, 5.6 s before and 4.4, 5.3,
  5.4, 9.0 s after. No difference that shows; not a measurement of a small one.

## What a real server answers (`ask.mjs`, `ask.out.txt`)

| `mast_callers` on vscode, no file named | Verified before | With the prototype |
|---|---|---|
| `registerSingleton` | 5 | 444 |
| `createDecorator` | 0 | 184 |
| `registerAction2` | 0 | 0 |

1. **`registerAction2` is a defect of its own, D331.** 519 callers are stored, 323 of them top level. Two files
   export the name, and the tool answers for the first by path, a test fixture, without saying so.
   `createDecorator` has 740 more in a second file.
2. **`potential_matches` still lists the calls now verified.** The count cut off did not move. A chunk is taken
   out when a verified caller has its symbol name, and a top-level chunk has none.

## What building it needs

- The row's kind is new and hidden from search, `mast_exports`, the skeleton, `mast_signature`, `mast_outline` and
  every lookup by name; it is not exported, which most of those already ask. One matrix test over the tools.
- `potential_matches` leaves out a top-level chunk that holds a verified call (2 above).
- One link for each file and function is all the table keeps. The answer names the first line.
- No link from code the parser could not read.
- An index built before has no such rows, so it must be rebuilt. 1.0.0 already rebuilds for the content hash.
- The scorecard change, and a call added, moved and removed at top level in the incremental suites.

## Not measured

Catch-up and one-edit time; a whole-repository n8n score.

## As built (2026-12-23)

The prototype's rule plus one: a file the parser could not read whole gets no row. Scored as above, against
the same baselines.

| | vscode | n8n `cli` |
|---|---|---|
| Right links added | 13,022 | 382 |
| Wrong links added | 9 | 0 |
| Top-level calls still lacking | 2,501 | 15 |
| Links of other callers changed | 0 | 0 |
| Index size | +0.2% | not measured again |

The 59 wrong links of the fixture that does not parse are gone. The nine left are receivers narrowed by a type
test. The vscode run needed a 12 GB heap for the scorecard, which holds the whole program; at the default it
ran out.
