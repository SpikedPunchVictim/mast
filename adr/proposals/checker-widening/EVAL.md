# checker-widening — eval manifest

**Record:** [`PROPOSAL.md`](PROPOSAL.md). No ADR yet.

Spike scripts and their output stay under `spikes/`. Nothing here writes into
`eval/results/`. The instrument is `eval-suite/graph-scorecard.mjs`, run as
`eval-suite/GRAPH-SCORECARD.md` describes. Corpora: n8n `9d9e9bf9` (a copy, index built by
`14a67bf`), directus `9dca3724a6` (a copy, no `node_modules`), this repository.

## s1 — cost and yield (`spikes/s1-cost-yield/`)

| File | What it is |
|---|---|
| `run.mjs <corpus> <graph.db> <work dir> <out.json> [--workspace-src] [--skip <dir>]` | Runs the scorecard once per tsconfig project `mast index --checker` would visit, one process each, and sums time, peak memory and the call-pair buckets over the union of keys. Needs a built `dist/` |
| `n8n.json` | n8n, the plain index, after the D152 fix. 80 projects scored, the root project out of memory |
| `n8n-after-the-existing-pass.json` | The same over the index `s3` left, root project skipped. `call_edges_by_the_rule_that_stored_them` has the `checker` edges |

## s2 — how long a checker edge lives (`spikes/s2-checker-edge-lifetime/`)

| File | What it is |
|---|---|
| `repro.sh <work dir>` | Three fixtures: A, a third file changes what a call resolves to (D150); B, a full index without `--checker` (D151); C, a method called on what a function returns |
| `repro.out.txt` | Its output on `7da5ba0` |

## s3 — the shipped pass on real repositories (`spikes/s3-existing-pass-on-n8n/`)

| File | What it is |
|---|---|
| `run.sh <corpus> <state dir> <out dir>` | Copies the state dir and runs `mast index --incremental --checker` on the copy under `time -l` |
| `pass.out.txt`, `pass.err.txt` | n8n: exit 134, the counts of what was written before, and the error without its stack frames (D153) |
| `classify-checker-edges.py <cards> <graph.db> <out.json>` | The `checker` edges by how the scorecard judged them and what the compiler has from the same caller |
| `checker-edges.json` | Its output on n8n (D155, and the samples D154 was read from) |
| `caller-span.sql` | For every `checker` edge, whether its call line is inside a chunk of the symbol it is from |
| `caller-span.out.txt` | n8n (D154) |
| `directus/`, `mast/` | `pass.out.txt`, `time.txt` and `caller-span.out.txt` for the two other corpora |

## s4 — what the lacking pairs are (`spikes/s4-what-the-lacking-pairs-are/`)

| File | What it is |
|---|---|
| `classify.py <cards> <graph.db> <out.json>` | Each lacking call pair by what the calling file's import rows say about the callee |
| `decorators.py <cards> <graph.db> <corpus> <out.json>` | Of the lacking pairs with a top-level callee, how many have the name written as `@name` in the calling file. A text match |
| `n8n.json`, `n8n-decorators.json` | n8n |
| `mast.json`, `mast-decorators.json` | This repository, from the `mast` card of the `14a67bf` build |

The cards the two scripts read are the per-project scorecards `s1/run.mjs` leaves in its work
dir. They are not kept (n8n's are 80 files); `run.mjs` writes them again.

## P1, after the fix

| File | What it is |
|---|---|
| `s3-existing-pass-on-n8n/after-the-fix/pass.out.txt`, `time.txt` | `run.sh` on n8n with the fixed pass: exit 0, the counts, `time -l`, and the load averages |
| `s3-existing-pass-on-n8n/after-the-fix/caller-span.out.txt`, `checker-edges.json` | `caller-span.sql` and `classify-checker-edges.py` on that index |
| `s1-cost-yield/n8n-after-the-fixed-pass.json` | `s1` over that index, root project skipped |
| `s1-cost-yield/n8n-second-run.json` | `s1` over the plain index a second time, for timing; under load, see its `note` |
| `s2-checker-edge-lifetime/repro.after-the-fix.out.txt` | `repro.sh` on the fixed build |
| `s5-root-project/owners.mjs <corpus>`, `n8n.json` | Which project each file is given to, by discovery order and by the nearest tsconfig. Builds no program |

## s6 — decorators, and P2 (`spikes/s6-decorators/`)

Second corpus: nest `c3bc75c97` (a copy, no `node_modules`). Its root `tsconfig.json` maps
`@nestjs/*` to `packages/*` with `paths` and extends nothing, so the scorecard builds a
reference for it: `--root <nest> --tsconfig tsconfig.json`, one project.

| File | What it is |
|---|---|
| `decorators-by-parse.mjs <cards> <corpus> <out.json>` | Every decorator in every calling file, by a parse, matched to the call pair it is by file, caller name and callee name. Builds no program |
| `n8n.json`, `nest.json` | Before P2: n8n over the cards of the index the fixed pass left (`s1/n8n-after-the-fixed-pass.json`), nest over a plain index of `0cfcfcd` |
| `n8n-still-lacking.json`, `nest-still-lacking.json` | The same script over the cards of the P2 index, without the pass: the decorator pairs still lacking |
| `nest-compare.out.txt` | `graph-scorecard.mjs compare` of nest before and after P2 |
| `n8n-after.json` | `s1/run.mjs` over a plain n8n index of the P2 build, root project skipped |
| `n8n-after-with-the-pass.json` | The same after `mast index --incremental --checker` on that index, by the build with D159 fixed (`run.mjs ... --workspace-src --skip .`) |
| `pass-after-p2/` | `s3/run.sh` on the P2 index: `pass.out.txt`, `time.txt`, `caller-span.out.txt`, `checker-edges.json`, all of the build with D159 fixed |

## D152 (`spikes/d152/`)

| File | What it is |
|---|---|
| `n8n-before-the-fix.json` | `s1` on n8n with the scorecard before the fix: 70 wrong, 427 unjudged |
| `scorecard-*.compare.txt` | `compare` of each baseline with the same index scored after the fix |

## s7 — what P2 costs an index (`spikes/s7-index-cost/`)

| File | What it is |
|---|---|
| `run.sh` | Indexes a corpus from nothing with two builds in turn, several rounds, so both meet the same load |
| `n8n.out.txt` | n8n `9d9e9bf9`, the build of `0cfcfcd` (before P2) against the build after it, three rounds |

## s8 — a corpus with its packages installed (`spikes/s8-installed-packages/`)

| File | What it is |
|---|---|
| `run.sh` | Indexes a copy of nest's `sample/01-cats-app` and scores it with `node_modules` in place and moved aside |
| `cats.out.txt` | Its output |
| `card-with-node_modules.json`, `card-without-node_modules.json` | The two scorecards |

## s10 — calls through a namespace import (`spikes/s10-namespace-imports/`)

Corpora: n8n `9d9e9bf9`, nest `c3bc75c97`, directus `bac54f5` (`api/tsconfig.json`), vscode
`65f2c060` (`src/tsconfig.json`), this repository. All copies with nothing installed.

| File | What it is |
|---|---|
| `sites.mjs <corpus> <out.json> [--workspace-src] <tsconfig>...` | Every call and `new` whose callee is a chain rooted in a module namespace, by how the file got the namespace, how the call is written, what the compiler says is called, and whether that is declared in the imported file. Sites, not pairs. Builds programs, reads no index |
| `n8n.json`, `nest.json`, `directus.json`, `vscode.json`, `mast.json` | Its output: n8n over the six projects of s9, the others over one project each |
| `n8n-after.json` | `s1/run.mjs ... --workspace-src --skip .` over a plain n8n index of the build with the rule. Before is `s6-decorators/n8n-after.json` |
| `vscode-compare.out.txt` | `graph-scorecard.mjs compare` of vscode indexed by the build of `3ca0c9b` and by the build with the rule |
| `vscode-cards-summary.json` | The counts of the two scorecards, which are 180 MB each and not kept, and the keys newly wrong and newly unjudged |
| `js-beside-dts.sh <work> <mast before> <mast after>`, `js-beside-dts.out.txt` | A module that is `lib.js` with `lib.d.ts`, called through a named and a namespace import and as a tagged template, scored by both builds (D162) |

## s9 — the forms P2 does not read (`spikes/s9-decorators-not-read/`)

| File | What it is |
|---|---|
| `what-they-resolve-to.mjs` | Every decorator and call of a corpus, by what the compiler says the callee is: sites, not pairs |
| `nest.json` | nest `c3bc75c97`, its root project |
| `n8n.json` | n8n `9d9e9bf9`, six projects, `--workspace-src` |

## D156 — a caller listed twice (`spikes/d156/`)

| File | What it is |
|---|---|
| `overlap.mjs <state dir> <mast repo with dist/> <out.json> [how many symbols]` | Asks `mast_callers` for the most-called single-declaration top-level names and, for each potential match, whether its chunk holds a verified call and what else it mentions. Reads a copy of the state dir |
| `nest.json`, `n8n.json` | nest `c3bc75c97` and n8n `9d9e9bf9`, 200 names each, the build before the fix |
| `nest-after.json`, `n8n-after.json` | The same indexes, the build with the fix |

## s11 — two gaps in the scorecard (`spikes/s11-scorecard-gaps/`)

| File | What it is |
|---|---|
| `shapes-old-and-new-scorecard.out.txt` | `compare` of the shapes corpus, one index, scored by the scorecard of `ca3d294` and by the fixed one |
| `vscode-compare.out.txt` | The same for vscode `65f2c060`, the index of the namespace-rule build (before: the card `s10/vscode-cards-summary.json` counts) |
| `n8n-cli-compare.out.txt` | `compare` of the `n8n-cli` baseline of `ca3d294` with the same index scored by the fixed scorecard |

## s12 — a namespace another file exports, withdrawn (`spikes/s12-exported-namespace/`)

| File | What it is |
|---|---|
| `first-attempt.patch` | The attempt as it stood when it was reviewed, a diff of `src/` against `95788fa`. Not applied |
| `n8n-after.json` | `s1/run.mjs ... --workspace-src --skip .` over a plain n8n index of the build with the attempt, scored by the scorecard with D162 and D165 fixed. Before is `s10-namespace-imports/n8n-after.json` |
| `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `compare` of the two baselines of `95788fa` with that index |

## s13 — a namespace another file exports, with a stored record (`spikes/s13-exported-namespace-row/`)

| File | What it is |
|---|---|
| `n8n-after.json` | `s1/run.mjs ... --workspace-src --skip .` over a plain n8n index of the build as committed. Before is `s10-namespace-imports/n8n-after.json` |
| `n8n-after-before-the-review.json` | The same over the index of the build before the review's changes |
| `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `compare` of the two baselines of `26ee330` with that index |
| `shapes-compare.out.txt` | `compare` of the shapes baseline of `85eb507` with the one committed |
| `repair-fan-out.mjs`, `lib.mjs`, `repair-fan-out.out.txt` | The reviewer's script: 30 importers of a namespace whose module is missing, resolved, or a plain import, and how many are resolved again after an unrelated rename. As written, with this session's paths in `lib.mjs` (`MAST_DIST` overrides the build) |

## s14 — `ns.a.f()` and receivers typed `ns.T` (`spikes/s14-namespace-members/`)

| File | What it is |
|---|---|
| `members.mjs <corpus> <out.json> [--workspace-src] <tsconfig>...` | Every `ns.a.f()` by what `a` and `f` are, and every method call on a parameter, local or `this.f` whose written type is `ns.T`, by what `T` and the callee are. Sites, not pairs. Builds programs, reads no index |
| `vscode.json`, `n8n.json` | vscode `src/tsconfig.json`; n8n over the six projects of s9, `--workspace-src` |
| `fixture/`, `fixture.out.txt` | A module with a TypeScript namespace, a class and an interface, called through `import * as lib`: the symbol rows and call edges the build of `2dfc454` stores |


## s15 — every call by what its callee is (`spikes/s15-callee-kinds/`)

| File | What it is |
|---|---|
| `callee-kinds.mjs <corpus> <out.json> [--workspace-src] [--node-next] <tsconfig>...` | Every call expression by the declaration of the signature the compiler resolved: kind, how the call is written, distinct callees, and for a member of an interface how many classes name the interface in an `implements` clause. Sites, not pairs. Builds programs, reads no index. vscode needs `--max-old-space-size=12000`, n8n `14000` |
| `vscode.json`, `n8n.json`, `nest.json`, `mast.json`, `directus.json` | vscode `src/tsconfig.json`; n8n over the six projects of s9, `--workspace-src`; nest the root `tsconfig.json`; this repository `tsconfig.json` and `tsconfig.test.json`; directus `api/tsconfig.json`, `--workspace-src --node-next` |
| `directus-config-not-read.json` | directus without `--node-next`, kept to show the fallback is not what leaves 65% of its calls without a declaration |
| `summary.mjs <result.json>...`, `summary.txt` | The table of the proposal, derived from the five results |
| `fixture/`, `fixture.out.txt` | One callee of each kind and a call of each: the symbol rows and edges the build of `336cc6a` stores |

## s16 — a row for each method of an interface (`spikes/s16-interface-method-rows/`)

| File | What it is |
|---|---|
| `patch.diff` | The spike's change on a scratch copy of `8647855`: the extractor stores `Interface.method`, and the scorecard keys a method of a top-level interface. Not applied to this tree |
| `index-both.sh <base build> <patched build> <corpus> <state prefix>`, `index-<corpus>.out.txt` | One plain index by each build, one after the other: wall time, `graph.db` size, symbols by kind, chunks, edges by type and rule, and the call edges that end on a method of an interface |
| `mast-compare.out.txt`, `nest-compare.out.txt`, `vscode-compare.out.txt` | `graph-scorecard.mjs compare` of the patched scorecard's card over the base index and over the patched one (`run --tsconfig tsconfig.json`; vscode `--tsconfig src/tsconfig.json`, `--max-old-space-size=14000`). Exit 1 each: the new rows are `extra` to a symbol reference that was not widened |
| `n8n-base.json`, `n8n-patch.json` | `s1/run.mjs ... --workspace-src --skip .` from the scratch copy over the two n8n indexes |
| `analyse.mjs <base card> <patched card>`, `<corpus>-analysis.out.txt` | The call pairs that changed bucket, by how the call is written and the rule that stored the edge; for each newly wrong edge, the target the compiler has for the same caller and method name |
| `vscode-newly-wrong.txt` | The 180 keys |

## s17 — a row for each method of an interface, built (`spikes/s17-interface-method-rows-built/`)

| File | What it is |
|---|---|
| `run-all.sh <mast repo> <scratch dir> <n8n copy> <nest copy> <vscode copy>` | Indexes the shapes corpus, this repository, n8n, nest and vscode with the repo's `dist/` and scores each (`graph-scorecard.mjs run`; n8n also over 80 projects with `s1-cost-yield/run.mjs`). Writes to the scratch directory only |
| `index-and-score-<corpus>.out.txt` | The index line and the scorecard's printed card for each. Paths are written `$T` (the scratch directory) and `$R` (this repository) |
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each new card with the baseline it replaced. shapes exits 1 for the accepted edge on a narrowed receiver and for the fixture's merged class and interface, a key with two rows; this repository for an import of the s14 fixture that is newly `unjudged` |
| `n8n-80.json` | The 80-project union. Its base is `s16-interface-method-rows/n8n-base.json` |
| `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <s16 base card> <new card>`: the call pairs that changed bucket. The base cards were made by s16's patched scorecard over the index of `8647855` and are not kept |

## s18 — a `this` parameter (`spikes/s18-this-parameter/`)

| File | What it is |
|---|---|
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each new card with the baseline it replaced (s17's). Made with `s17-interface-method-rows-built/run-all.sh`; the shapes card was made again after the fixture gained its last case |
| `n8n-80.json` | The 80-project union with the final build. Its base is `s17-interface-method-rows-built/n8n-80.json` |
| `n8n-80-first-cut.json` | The same with the first cut, which dropped the class's `this` for any `this` parameter: 32 pairs written `this.m()`, same file, no longer agree |
| `n8n-80.json` (replaced) | Made again with the build after the review; the totals are the same as the one committed in `09cbdd5` |
| `vscode-analysis.out.txt`, `nest-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <s17 card> <new card>`, with the build after the review. The cards are not kept |
| `vscode-wrong-gone.txt` | The six call pairs that were `wrong` in s17's vscode card and are in no bucket now |
| `*-compare-after-review.out.txt` | `graph-scorecard.mjs compare` of each card made after the review with the baseline of `09cbdd5` it replaced. All four pass |

## s19 — a type name read where it is written, a `this` parameter read as a type (`spikes/s19-type-names-and-this-sides/`)

| File | What it is |
|---|---|
| `shapes-before-the-fix-compare.out.txt` | `graph-scorecard.mjs compare` of the shapes baseline of `453a042` with a card of the fixture's two new files as first written, indexed by the build of `453a042`: 4 pairs wrong, 6 lacking |
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | The same comparison for each card made with the final build by `s17-interface-method-rows-built/run-all.sh`. All four pass |
| `n8n-80.json` | The 80-project union with the final build. Its base is `s18-this-parameter/n8n-80.json`, and the totals and both breakdowns are equal |
| `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <card of 453a042> <new card>`: no call pair changed bucket. The cards are not kept |
| `vscode-analysis-first-cut.out.txt` | The same for the first cut, before either review: no pair changed either |
| `review-1-cases/`, `review-2-cases/` | The TypeScript the two review passes wrote, one case a file, stored as `.ts.txt` so that no index reads them |
| `tsc-view.mjs` | `node tsc-view.mjs <dir>`: what the compiler resolves each call in each `.ts` file of a directory to. Written by the first reviewer; `$R` in its import is this repository |
| `mutations.py` | `python3 mutations.py <copy of the extractor>` from the repository root: applies each of 31 mutations to `src/ast/extractors/typescript.ts`, runs the two test files, and restores the copy |


## s20 — why each lacking pair is lacking (`spikes/s20-what-still-lacks/`)

| File | What it is |
|---|---|
| `why-lacking.mjs <corpus root> <graph.db> <s1 summary.json> <s1 work dir of cards> <scratch dir> <out dir> [--jobs N]` | For every call pair the 80-project union lacks: what the receiver of its first call site is, what the callee is, and whether a resolver following only declared types reaches the compiler's target. Reads the corpus, the index and s1's cards; writes `n8n.json` and `summary.txt` to the out dir and `pairs.jsonl` to the scratch dir. The scorecard's pair-forming code is copied into it (the scorecard runs on import), and the copy is checked by finding every lacking pair again with the same "written as" row. About 85 s with `--jobs 4` |
| `n8n.json` | Counts per group, with up to five example sites each. Paths are relative to the n8n root. Over the index and cards of `d7fe019` (`s19-type-names-and-this-sides/n8n-80.json`) |
| `summary.txt` | The same as text: the cross-check, the split by verdict, and the groups per "written as" row |

## s21 — what a field or a parameter holds (`spikes/s21-field-bindings/`)

| File | What it is |
|---|---|
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each card made by `s17-interface-method-rows-built/run-all.sh` with the baseline of `d7fe019` it replaced. All four pass |
| `n8n-80.json` | The 80-project union. Its base is `s19-type-names-and-this-sides/n8n-80.json` |
| `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <card of d7fe019> <new card>`. The cards are not kept |
| `vscode-newly-wrong-and-unjudged.txt` | The 12 and the 7 keys |

## s22 — a receiver typed with a type alias (`spikes/s22-alias-receivers/`)

| File | What it is |
|---|---|
| `tsc-view.mjs` | Prints the declarations the compiler names for each `x.m()` in a file. Used to settle which parent or part declares a member before the change was designed |
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each card made by `s17-interface-method-rows-built/run-all.sh` with the baseline of `ae60932` it replaced. All four pass |
| `n8n-80.json` | The 80-project union. Its base is `s21-field-bindings/n8n-80.json` |
| `n8n-80-before-review.json` | The same union for the build before the review's two fixes |
| `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <card of ae60932> <new card>`. The cards are not kept |
| `review/` | The cases the adversarial review built (`*.ts.txt`) and its compiler probe (`probe.cjs`); `not-indexed` there was a stub package |

## s23 — a receiver declared with a union (`spikes/s23-union-receivers/`)

| File | What it is |
|---|---|
| `union-receivers.mjs` | Counts the call sites whose receiver is declared with a union, whether every member declares the method in an indexed row, how many declarations the members lead to, and whether the compiler names the same set at the call. Reads the corpus, a `graph.db` and the s1 cards; writes only to its out dir and a scratch dir |
| `n8n.json`, `summary.txt` | Its result on n8n, with the graph and cards of `ddd2a7f` (s22) |
| `vscode.json`, `vscode-summary.txt` | Its result on vscode (`--single src/tsconfig.json`), same build |
| `n8n-sites.jsonl.gz`, `vscode-sites.jsonl.gz` | One record per site |
| `narrowing.mjs` | For the sites whose members lead to several declarations: whether a guard on the receiver is visible to the parser before the call, under six rules. Reads the corpus and a sites file; writes its out file only |
| `vscode-narrowing.json`, `n8n-narrowing.json` | Its results |

## s24 — a union receiver with one declaration, built (`spikes/s24-union-one-declaration/`)

| File | What it is |
|---|---|
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each card made by `s17-interface-method-rows-built/run-all.sh` with the baseline of `ddd2a7f` it replaced. All four pass |
| `n8n-80.json` | The 80-project union. Its base is `s22-alias-receivers/n8n-80.json` |
| `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <card of ddd2a7f> <new card>`. The cards are not kept |
| `review/findings.txt` | What the adversarial review found and where each case now lives as a test. Its scratch projects were not kept |

## s25 — `expr.m()`, and `new X().m()` built (`spikes/s25-expr-chains/`)

| File | What it is |
|---|---|
| `why-lacking-n8n.json`, `why-lacking-summary.txt`, `why-lacking-pairs.jsonl.gz` | `s20-what-still-lacks/why-lacking.mjs` run unchanged on the graph and cards of `616bead`, with its per-pair records (one line for each of the 10,330 lacking pairs) |
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each card of the `new X().m()` build with the baseline of `616bead` it replaced. All four pass |
| `n8n-80.json` | The 80-project union. Its base is `s24-union-one-declaration/n8n-80.json` |
| `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <card of 616bead> <new card>`. The cards are not kept |
| `review/` | The adversarial review's project (`*.ts.txt`), its compiler probe (`probe.mjs`), and what the change (`new.txt`), `616bead` (`old.txt`) and the compiler (`tsc.txt`) each gave. Made before the D177 fix |

## s26 — the declared type of a member, counted (`spikes/s26-member-types/`)

| File | What it is |
|---|---|
| `count.mjs` | Counts, with the TypeScript parser alone, the members the indexed files declare and the form of what each is annotated with. Reads a corpus and its `graph.db`; writes the one JSON it is given |
| `n8n.json`, `nest.json`, `vscode.json` | Its output on each corpus, with the graph of `f15c28a`. The upper bound on the rows of `member_types`, set beside the edges the index stored then |

## s27 — a chain of members, built (`spikes/s27-member-chains/`)

| File | What it is |
|---|---|
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each card of the stage 1 build with the baseline of `f15c28a` it replaced. All four pass. The shapes card has the new `member-chain` package in it |
| `n8n-80.json` | The 80-project union. Its base is `s25-expr-chains/n8n-80.json` |
| `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <card of f15c28a> <new card>`. The cards are not kept |
| `review/` | The adversarial review: its project, scripts, outputs, and `findings.txt`, which says what each finding became and what is still open. Its outputs were made before the D179 to D182 fixes |

## s28 — a call in the chain, built (`spikes/s28-call-in-chain/`)

| File | What it is |
|---|---|
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each card of the stage 2 build with the card of `7712ff8` (for shapes, the baseline it replaced). All four pass. The shapes card has the four new call-in-chain functions of `member-chain` in it |
| `n8n-80.json` | The 80-project union. Its base is `s27-member-chains/n8n-80.json` |
| `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <card of 7712ff8> <new card>`. The cards are not kept |
| `before-the-review-fixes/` | The same six outputs for the build the review was given, before the D183 and D184 fixes and the three never-committed ones. Its `n8n-80.json` was not kept: the union totals were the same |
| `review/` | The adversarial review: its four projects, the author's reproductions (`author/`), scripts, outputs, and `findings.txt`, which says what each finding became and what is still open |


## s29 — `ident.m()`, what the receivers are (`spikes/s29-ident-receivers/`)

| File | What it is |
|---|---|
| `why-lacking-summary.txt`, `why-lacking-n8n.json`, `why-lacking-pairs.jsonl.gz` | `s20-what-still-lacks/why-lacking.mjs` run again on the n8n index and the 80-project card of `20cc5c3`: each of the 7,767 lacking pairs by how it is written, what its receiver is and whether declarations alone reach the compiler's target. The list under `== ident.m()` is what stage 3 was planned from |

## s30 — a call on a local constant, built (`spikes/s30-local-constants/`)

| File | What it is |
|---|---|
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each card of the stage 3a build with the baseline of `20cc5c3` it replaced. All four pass. The shapes card has the new `local-constant` package in it; it and the card of this repository were made again after the package and the documents were written |
| `n8n-80.json` | The 80-project union. Its base is `s28-call-in-chain/n8n-80.json` |
| `mast-analysis.out.txt`, `n8n-core-analysis.out.txt`, `n8n-cli-analysis.out.txt`, `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <card of 20cc5c3> <new card>`. The nest and vscode cards are not kept |
| `vscode-newly-wrong.txt`, `vscode-newly-wrong-sites.out.txt` | The 17 pairs wrong on vscode's card of this build and not on the card of `20cc5c3`, and for each the call with the lines before it that narrow the constant. `swapDiffSides` has no lines printed by the script; its guard, `!(diffInput instanceof DiffEditorInput)` four lines above the call, was read by hand |
| `before-the-review-fixes/` | The union and the five analyses for the build before the fixes for an annotated constant, a JSDoc `@type`, an awaited constant and an intersection |
| `review/` | The adversarial review: its projects, scripts and outputs, and `findings-as-reported.txt`, its report as handed back |
| `author/` | The author's project for D187 and D188, and `pins.mjs` with its output: 15 mutations against the test file after the fixes |
| `findings.txt` | What each finding became, what was run again by the author, and what was not checked |

## s31 — a function's return and an exported constant, what there is to gain (`spikes/s31-constants-and-returns/`)

| File | What it is |
|---|---|
| `why-lacking-summary.txt`, `why-lacking-n8n.json`, `why-lacking-pairs.jsonl.gz` | `s20-what-still-lacks/why-lacking.mjs` run again on the n8n index and the 80-project card of `2a026d4`: each of the 6,809 lacking pairs by how it is written, what its receiver is and whether declarations alone reach the compiler's target |
| `group.mjs`, `pairs.mjs`, `ident-receivers.out.txt` | The `ident.m()` pairs grouped by what the name is |
| `routes.mjs`, `import-routes.out.txt` | For the 706 pairs on an imported constant, how the importing file reaches it: declared in the file the import resolves to, behind an `export *`, or re-exported by name |
| `function-returns.mjs`, `function-returns.out.txt` | The pairs whose receiver is what a call of a function returns, by the form of the call |

## s32 — the same, built (`spikes/s32-constants-and-returns-built/`)

| File | What it is |
|---|---|
| `shapes-compare.out.txt`, `mast-compare.out.txt`, `n8n-core-compare.out.txt`, `n8n-cli-compare.out.txt` | `graph-scorecard.mjs compare` of each card of the stage 3b build with the baseline of `2a026d4` it replaced. All four pass. The shapes card has the new `returned-and-exported` package in it |
| `n8n-80.json` | The 80-project union. Its base is `s30-local-constants/n8n-80.json` |
| `mast-analysis.out.txt`, `n8n-core-analysis.out.txt`, `n8n-cli-analysis.out.txt`, `nest-analysis.out.txt`, `vscode-analysis.out.txt` | `s16-interface-method-rows/analyse.mjs <card of 2a026d4> <new card>`. The nest and vscode cards are not kept |
| `newly-wrong.mjs`, `vscode-newly-wrong.txt`, `vscode-newly-wrong-sites.out.txt` | The 7 pairs wrong on vscode's card of this build and not on the card of `2a026d4`, and each call with its guard, read by hand in the vscode copy |
| `before-the-review-fixes/` | The union, three compares, the vscode analysis and its newly wrong pairs for the build the review was given. Every count is the same as after the fixes |
| `review/` | The adversarial review: its six projects and two reproductions, scripts, outputs (`out/p?.fixed.*` are the author's runs with the fixed build), and `findings-as-reported.txt` |
| `author/` | `mutants.py` and its output (31 mutants of the final code), and the review's incremental suites run again after the fixes |
| `findings.txt` | What each finding became, what was run again by the author, and what was not checked |

## s33 — the generic step, what there is to gain (`spikes/s33-generic-step/`)

| File | What it is |
|---|---|
| `why-lacking-summary.txt`, `why-lacking-n8n.json`, `why-lacking-pairs.jsonl.gz`, `pairs.mjs` | `s20-what-still-lacks/why-lacking.mjs` run again on the n8n index and the 80-project card of the stage 3b build: each of the 5,887 lacking pairs by how it is written, what its receiver is and whether declarations alone reach the compiler's target |
| `generic-callees.mjs`, `generic-callees.out.txt` | The 929 pairs marked "plus a generic step", grouped by the call the type is read off, found in the source text |

## s34 — the generic step, built (`spikes/s34-generic-step-built/`)

| File | What it is |
|---|---|
| `*-compare.out.txt`, `vscode-analysis.out.txt`, `n8n-80.json` | `eval-suite/graph-scorecard.mjs compare`, `s16-interface-method-rows/analyse.mjs` and the 80-project card of the fixed build, against the cards of `6177448` (the fixture against the baseline of `4970b03`) |
| `before-the-review-fixes/` | The same for the first build, the one the review was given |
| `n8n-index-timing.out.txt` | The n8n index timed in turn with the build of `4970b03` and this one |
| `findings.txt` | What the review found and what each finding became |
| `review/cases`, `review/inc`, `review/scripts` | The review's six projects, nine edit sequences and scripts (`check.sh`, `inc.sh`, `probe.mjs`, `mutate.py`); TypeScript kept as `.txt` |
| `review/fixed/` | Those projects and sequences run again by the author with the fixed build |
| `author-mutants.out.txt` | 14 single mutations of the fixed build against the new test file |

## s35 — a decorator constant given to a generic call, what there is to gain (`spikes/s35-decorator-argument/`)

| File | What it is |
|---|---|
| `reach.mjs`, `reach.out.txt` | A simulation on the vscode card of `13071ca`: every `x.get(IX).m()` where `IX` is set to `createDecorator<X>(…)`, judged by the pairs the card has for the caller. Parses with the TypeScript parser and resolves nothing |
| `other-corpora.out.txt` | Text counts of the same shape in the nine other checkouts (backstage's `createApiRef<T>` and `useApi`) |

## s36 — several edges for one call, measured again (`spikes/s36-union-several-edges/`)

| File | What it is |
|---|---|
| `vscode.json`, `vscode-summary.txt`, `vscode-sites.jsonl.gz`, `vscode-narrowing.json` | s23's two scripts run again on the graph and card of `13071ca` |
| `gain.mjs`, `vscode-gain.json` | The several-declaration sites split by whether rule C2 refuses them, with the edges and the lacking pairs of each group. Carries a copy of s23's rule. Writes its out file only |
| `nest.json`, `nest-summary.txt` | s23's count on nest, same build |
| `other-corpora.sh` | Writes the tracked files of a checkout to a scratch dir with `git archive`, indexes them there and runs s23's two scripts. The checkout is only read |
| `other/` | Its results for directus, langchainjs, opentelemetry-js, strapi, pulumi and backstage, with the commit of each in `commits.txt`. No scorecard: the Q4 lines say nothing |


## s37 — the carried-type rule, built (`spikes/s37-carried-type-built/`)

| File | What it is |
|---|---|
| `*-compare.out.txt`, `vscode-analysis.out.txt`, `n8n-80.json` | `eval-suite/graph-scorecard.mjs compare`, `s16-interface-method-rows/analyse.mjs` and the 80-project card of the final build, against the cards of `13071ca` |
| `first-build-vscode-analysis.out.txt` | The same analysis for the first build, the one the review was given |
| `n8n-index-timing.out.txt` | The n8n index timed in turn with a build of `92d9a16` and this one |
| `mutants.py`, `mutants.out.txt` | 28 single mutations of the final build, each run against `carried-type-edges.test.ts` and `in-list-batching.test.ts`. Changes `src/` while it runs and puts each file back |
| `other-corpus.sh`, `backstage.out.txt` | The tracked files of a checkout written to a scratch dir with `git archive`, indexed there, and what the rule stored and read counted from the graph. The checkout is only read. No scorecard |
| `findings.txt` | What the review found and what each finding became |
| `review/cases`, `review/scripts` | The review's seven projects and its scripts (`go.sh`, `who.mjs`, `inc.sh`, `scen.sh`, `mk6.sh`); TypeScript kept as `.txt`. `first-build.out.txt` is the review's run, `fixed-build.out.txt` the author's with the final build |


## s38 — several edges for one call, built (`spikes/s38-union-several-edges-built/`)

| File | What it is |
|---|---|
| `part1/` | `eval-suite/graph-scorecard.mjs compare` and `s16-interface-method-rows/analyse.mjs` for the build with unions written in the annotation only, against the cards of `097ddc0` |
| `part2/` | The same for the build with unions behind an alias too and rule C2 of s23 as the guard: the one the review was given |
| `final/` | The same for the final build, with `n8n-80.json`: the 80-project totals before, at part one, at part two and at the end |
| `index-timing-and-marked-rows.out.txt` | The vscode index timed in turn with a build of `097ddc0` and the part-two build on a loaded machine, the final build's times, and the count of rows with `one_of` in each index |
| `mutants.py`, `mutants.out.txt` | Single mutations of the final build, each run against `union-several-edges.test.ts`, `union-receiver-edges.test.ts`, `alias-receiver-edges.test.ts` and `one-of-callers.test.ts`. Changes `src/` while it runs and puts each file back |
| `findings.txt` | What the review found and what each finding became |
| `review/cases`, `review/scripts` | The review's projects and its scripts (`idx.sh`, `cmp.sh`, `tsc.mjs`); TypeScript kept as `.txt`. `fixed-build.out.txt` is the author's run with the final build, `compiler.out.txt` what `tsc.mjs` prints for the project |


## s39 — why each pair is still lacking after step 2 (`spikes/s39-what-still-lacks-after-step-2/`)

| File | What it is |
|---|---|
| `n8n/` | `s20-what-still-lacks/why-lacking.mjs` on the n8n index and the 80-project card of the build of `f2abfd0`: `s1-summary.json` (the card totals), `why-lacking-summary.txt`, `why-lacking.json`, and each of the 5,080 lacking pairs in `why-lacking-pairs.jsonl.gz` |
| `vscode/` | The same for vscode's 33,251 lacking pairs, the first run of the script on that corpus. The summary's first line and its `$N8N` are the script's fixed text |
| `one-card-summary.mjs` | Writes the summary and cards directory `why-lacking.mjs` expects from a card of a corpus scored as one program: `node one-card-summary.mjs <card.json> <cards dir> <summary.json>` |
| `probe/` | A small project for the largest groups (TypeScript kept as `.txt`) and `edges.out.txt`, every call edge the build of `f2abfd0` stores for it |
| `findings.txt` | How it was run, the cross-checks, the totals, and for each large group what was and was not checked against the resolver |

`why-lacking.mjs` reads the memory limit of its child from `WHY_LACKING_CHILD_MB` since this
spike (default 4096): vscode as one program needs more, and was run with 13000.

## s40 — a call that returns the value it is given, written `new X(…)` (`spikes/s40-identity-call-of-new/`)

| File | What it is |
|---|---|
| `identity-new.mjs` | The rule, measured with the compiler and no index: `node identity-new.mjs <corpus root> <tsconfig> <prefix or ''> <pairs.jsonl.gz or -> <out.json>`. vscode needs `--max-old-space-size=13000` |
| `vscode.json` | vscode: 14,464 sites with an edge, the compiler names the same method at each; 5,373 of s39's 33,251 lacking pairs placed at their first site |
| `nest.json`, `n8n-*.json` | nest and five n8n projects: the rule gives no edge |
| `instrument-check/` | A fixture (TypeScript kept as `.txt`) and the script's output on it as written and with the method looked up from the parent first, which reports two wrong sites |
| `findings.txt` | The rule, the numbers, what is inferred and what was not done |

## s41 — the rule of s40 built, and every corpus scored (`spikes/s41-given-argument-built/`)

| File | What it is |
|---|---|
| `run-corpora.sh` | Indexes the shapes fixture, mast, nest, n8n and vscode with the repository's `dist/`, scores each with `eval-suite/graph-scorecard.mjs`, and compares with the cards of the build before. `T=<scratch with the corpus copies and s50/> R=<repository root> sh run-corpora.sh` |
| `out/*-compare.txt` | Each corpus's compare. vscode: 5,255 pairs from lacks to agree, wrong 249 before and after. Every other corpus: no pair moved but mast's own new code |
| `out/n8n-80.json` | n8n's 80 projects (`s1-cost-yield/run.mjs`): agree 61,653, wrong 1, lacks 5,080, as before |
| `out/vscode-analysis.txt` | `s16-interface-method-rows/analyse.mjs` on vscode's two cards: absent -> wrong 0 |
| `out/nest-compare-odd-run.txt` | The one nest card of four whose reference was three pairs short (D203) |
| `mutants.py`, `out/mutants.out.txt` | 24 single changes to the new code run against its tests: 23 killed, X4 survives |
| `findings.txt` | What was built, the numbers, how it differs from the spike, what is known and left |

## s42 — a member typed with an intersection, and a member written in an alias's object type (`spikes/s42-intersection-member-types/`)

| File | What it is |
|---|---|
| `tally.mjs`, `out/tally-n8n.txt`, `out/tally-vscode.txt` | s39's per-pair records counted again by the member on the way: n8n 986 pairs through `helpers`, vscode 8 through `fileSystemProvider`. `node tally.mjs <why-lacking-pairs.jsonl.gz>` |
| `helpers-parts.mjs`, `out/helpers-parts.n8n.txt` | Every property of a file annotated with an intersection, its parts in order, and any member name two parts declare (n8n: 0). Syntax only. `node helpers-parts.mjs <file.ts> [property]` |
| `probe/`, `calls.mjs`, `out/probe-calls.txt` | A project of the n8n shapes and the awkward cases, indexed by the build of e5640af and scored by `eval-suite/graph-scorecard.mjs`; every call pair with its verdict. `node calls.mjs <card.json>` |
| `findings.txt` | What is read today (the first part only; nothing for an alias's object type), what the reference says when two parts declare a method, and the rule proposed |

## s43 — the rule of s42 built, and every corpus scored (`spikes/s43-intersection-member-types-built/`)

| File | What it is |
|---|---|
| `run-corpora.sh`, `out/run-corpora.out.txt` | Indexes the shapes fixture, mast, nest, n8n and vscode with the repository's `dist/`, scores each, and compares with the cards of f2abfd0. `T=<scratch with the corpus copies and s50/> R=<repository root> sh run-corpora.sh` |
| `out/n8n-80.json` | n8n's 80 projects: agree 62,548, wrong 1, lacks 4,185 (895 pairs from lacks to agree). `out/n8n-80-before-review.json` is the first build, before the review's fixes: 899 |
| `out/*-compare.txt`, `out/vscode-analysis.txt` | Each corpus's compare. nest and shapes: no pair moved. vscode: 5,305 from lacks to agree against f2abfd0 (5,255 of them stage 6's), absent -> wrong 0 |
| `older-wrong-edges.*.txt` | The probe that reproduces D204 and D205 on a build of e5640af |
| `mutants.py`, `out/mutants.out.txt` | 22 single changes to the new code run against its tests: 22 killed |
| `findings.txt` | What was built, the numbers, how it differs from s42, what the review found, what is known and left |

## s44 — a call given a class by its bare name, sized on vscode, nest and n8n (`spikes/s44-class-argument-of-a-call/`)

| File | What it is |
|---|---|
| `class-argument.mjs`, `out/vscode.json`, `out/nest.json`, `out/n8n-*.json` | Every method call whose receiver comes from a call given a class of the corpus by name, grouped by how the callee is declared, each checked against the compiler; and the pairs still lacking in a card that it would place. vscode: 2,987 sites through `createInstance`, 0 where the compiler names another method, 746 pairs. `node class-argument.mjs <corpus root> <tsconfig> <prefix or ''> <why-lacking-pairs.jsonl.gz or -> <card.json or -> <out.json>` |
| `probe/`, `out/probe-calls.txt` | The `createInstance` shapes and seven awkward forms, indexed by the build of 1256818 and scored by `eval-suite/graph-scorecard.mjs` (listed with s42's `calls.mjs`): no edge today for any |
| `still-lacking-tally.mjs`, `out/still-lacking-tally.vscode.txt` | s39's records that the card of 1256818 still lacks, by factory and by what the receiver is |
| `by-factory.mjs`, `out/by-factory.bind.vscode.txt` | The 1,301 still-lacking vscode pairs whose callee is a constant set to `x.m.bind(x)` |
| `findings.txt` | The numbers, the rule they point at, and two things found on the way |

## s45 — a call of a constant bound to a method, built, and every corpus scored (`spikes/s45-bound-constants-built/`)

| Instrument | What it does | Writes |
|---|---|---|
| `run-corpora.sh` | Indexes shapes, mast, nest, n8n and vscode with `dist/`, scores each with `eval-suite/graph-scorecard.mjs`, compares with the cards of 1256818, and counts `bound_constants` rows. Needs `T` (scratch with the corpus copies and `s57/`) and `R` (the repository). | `$T/s61/`; the kept copies are in `out/` |
| `mutants.py` | 37 mutations of the stage's code, each run against `bound-constant-edges.test.ts` and `returned-and-constant-edges.test.ts`. | stdout; `out/mutants.out.txt` |
| `probe-dual/` | The three files of D206 and the scorecard of the build of 020cac6 over them. | — |
| `probe-barrel-constant/` | The scratch test of D207 (and D208, before its fix) and what it printed. Run by copying it to `src/indexer/__tests__/`. | — |

Result: `findings.txt`. vscode 1,423 pairs from lacks to agree, 0 from absent to wrong; no other corpus stores a row.

## s46 — `new X()` of an interface name sized, D206 and D207 fixed, every corpus scored (`spikes/s46-new-of-an-interface-name/`)

| Instrument | What it does | Writes |
|---|---|---|
| `count.mjs` | One compiler program over a corpus: every `new X(…)` whose name is an interface or alias of the corpus and no class, and whether the type made is that interface. Needs no index. | the `<out.json>` it is given; kept in `out/` |
| `run-corpora.sh` | As s45's, comparing with the cards of c0cae0a. | `$T/s62/`; the kept copies are in `out/` |
| `mutants.py` | 9 mutations of the two fixes against three test files. | stdout; `out/mutants.out.txt` |

Result: `findings.txt`. 0 of 96,495 `new X()` sites make the interface of such a name; no agreeing pair lost on any corpus; one wrong pair gone from the shapes fixture (D193).

## s47 — a call that returns `InstanceType` of the class it is given, built and narrowed after review (`spikes/s47-instance-type-argument-built/`)

| Instrument | What it does | Writes |
|---|---|---|
| `run-corpora.sh` | As s46's, comparing with the cards of 47d8029. | `$T/s63/`; the kept copies are in `out/` |
| `mutants.py` | 20 mutations of the rule against three test files. | stdout; `out/mutants.out.txt` |

Result: `findings.txt`. No pair changes on vscode, n8n, nest or the shapes fixture; an adversarial review gave eleven wrong edges for s44's overload guard (D209), and the narrowed rule does not read vscode's own `createInstance` (D210; closed by s48's stage 9b). The vscode card was run after the commit of the rule, once the machine had memory.

## s48 — the type another signature takes, asked in its own file whether a class can be given as it; built and every corpus scored (`spikes/s48-type-that-refuses-a-class-built/`)

| Instrument | What it does | Writes |
|---|---|---|
| `run-corpora.sh` | As s47's, comparing with the cards of db3028b. | `$T/s64/`; the kept copies are in `out/` |
| `mutants.py` | 26 mutations of the stage against three test files. | stdout; `out/mutants.out.txt` |

Result: `findings.txt`. vscode gains 420 agreeing pairs (209,577 to 209,997) and none wrong; n8n, nest and the shapes fixture do not move. An adversarial review before the commit gave D211 and D212, both fixed.

## s49 — R3: a call written as the argument of a call that returns its argument, read as a chain (`spikes/s49-call-as-argument-built/`)

| Instrument | What it does | Writes |
|---|---|---|
| `run-corpora.sh` | As s48's, comparing with the cards of 244b8ee. `SKIP_VSCODE=1` stops before vscode. | `$T/s65/`; the kept copies are in `out/` |
| `mutants.py` | 24 mutations of R3 against four test files. | stdout; `out/mutants.out.txt` |

Result: `findings.txt`. vscode 577 pairs from lacks to agree, 0 newly wrong, nothing lost (card run after the commit, once the machine had memory). n8n, nest, the shapes fixture and mast's own source: no pair wrong, nothing lost. A review before the commit gave D213 and D214, both fixed.


## s50 — how often the corpora have the shape of each open wrong-edge defect (`spikes/s50-open-wrong-edge-census/`)

| Instrument | What it does | Writes |
|---|---|---|
| `census.mjs` | Parses every source file of each corpus (no checker, no index) and lists the sites with the shape of D178, D185, D186/D192, D187 and D188. | the JSON it is given; the kept copy is `out/census.json` |

Result: `findings.txt`. Upper bounds of 0 to 323 sites per defect per corpus; none of them shares a caller with a wrong pair on the vscode, n8n cli or nest cards, so no wrong pair on those cards comes from the six.

## s51 — the markdown chunker's heading boundaries, for D215, D216 and D217 (`spikes/s51-markdown-boundaries/`)

Outside the checker-widening decision; numbered here with this session's spikes. Each script reads `.md` files only and prints to stdout.

| Instrument | What it does | Writes |
|---|---|---|
| `diverge.mjs` | Compares the built chunker's depth-2 heading chunks with a reference reading (front matter skipped, CommonMark fences; `LENIENT=1` adds the chunker's one departure). Needs `dist/` built. | stdout; kept as `out/diverge.out.txt` |
| `front-matter.mjs` | Lists files whose line 1 is `---`: closed or not, and regions holding a `#` line or a line not shaped like a YAML key. | stdout; `out/front-matter.out.txt` |
| `encodings.mjs` | Counts files with CRLF endings or a leading BOM, and backtick fence lines with a backtick in the info string. | stdout; `out/encodings.out.txt` |
| `old-scan.mjs` | The pre-fix scan, re-typed from eb28276, on the files given. | stdout; `out/old-scan-proposal.out.txt` |

Result: `findings.txt`. After the fix, the chunker matches the lenient reference on all 4,488 files of six roots; strict CommonMark differs on 2, both where the departure keeps a heading the author wrote.

Promoted to `eval-suite/markdown-boundaries.mjs` (2026-10-14), the repeatable form: the reference reading is `eval-suite/markdown-boundaries-lib.mjs`, tested in `eval-suite/__tests__/markdown-boundaries.test.mjs`, and it also reads CRLF, a BOM and a tab-indented fence as the chunker now does. It exits 1 when any file differs; `--strict` lists where strict CommonMark would. First run: 0 of 4,487 files differ on the six roots (directus has 96 distinct files: s51's 97 counted a symbolic link twice, see its findings), and `--strict` lists the same 2 arch files.

## s52 — why each call pair is still lacking after R3, vscode (`spikes/s52-what-still-lacks-after-r3/`)

s39's method, run again on vscode's R3 card (`$T/s65/vscode.json`, build 0452837) and an index of the same copy made by `dist/` at b7c58e4 (the same resolver). It reuses `s39…/one-card-summary.mjs` and `s20…/why-lacking.mjs` unchanged, with `WHY_LACKING_CHILD_MB=13000`.

| Instrument | What it does | Writes |
|---|---|---|
| `tally.mjs` | Counts `why-lacking-pairs.jsonl.gz` in s39's groups (V1–V6, which overlap) and in 24 exclusive groups (first matching rule wins) that sum to the card's lacks. | stdout; kept as `tally.out.txt` |
| `probe/` | A 9-file project indexed with `dist/`; `edges.out.txt` is every call edge it stored. The compiler was not run on it. | — |

Result: `findings.txt`. 33,251 → 25,526 lacking; 7,159 of the 7,725 that left were "needs inference" (R3's target). The largest groups are an unexplained "declared" remainder (4,045), callback parameters (3,627) and unions (2,516). The largest reproduced on the probe are a class inside a function (1,636), a field set from a function call (891), a top-level constant's initializer (836), `extends ns.X` (808) and an object type literal (515).

## s53 — why 4,045 "declared" vscode pairs have no edge (`spikes/s53-g23-diagnosis/`)

A diagnosis of s52's group G23 against a fresh index of vscode made by `dist/` at b7c58e4. The scripts read the records of s52 and the index's `graph.db` (read-only); each has its `.out.txt`. `probe/` holds the small projects as `.txt`, and `edges.out.txt` every call edge they stored. The compiler was not run on a probe.

| Instrument | What it does |
|---|---|
| `g23-pairs.mjs` | Re-applies s52's `tally.mjs` rules and keeps the 4,045 G23 records. |
| `near-miss.mjs` | Per pair, what the caller's row has stored: no row, an edge of the same method name on another row, edges with none of that name, or no call edges. |
| `extract-split.mjs` | Runs the built extractor on each caller's file: did it write the compiler's callee, another owner of the name, or no call of that name. |
| `marker-rule.mjs`, `chain-steps.mjs`, `field-forms.mjs`, `head-decl.mjs`, `classify.mjs` | The rules that count each cause; `classify.mjs` applies them in order, first rule wins. |

Result: `findings.txt`. Near misses (an edge on another row of the method's name) are 189 of 4,045; no caller row is missing. Causes a probe reproduced cover 2,780 pairs; 1,265 stay unexplained. One defect filed, D218: a method under `[Symbol.for(…)]` stops every chain through its class (204 pairs here, 160 of them `URI.toString`).

## s54 — D218 fixed, measured on vscode (`spikes/s54-d218-symbol-keys/`)

| Instrument | What it does |
|---|---|
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored with the fix, compared with the R3 card (`compare.out.txt`). |
| `b1-subset.mjs` | Of s53's 204 B1 pairs, how many moved between the two cards. Needs the two cards and s53's `classify.mjs` output from `$T`. |

Result: `findings.txt`. agree +196, lacks −196, wrong 249 unchanged, no agreeing pair lost; 184 of the 204 B1 pairs now agree. The other 20 have a step whose return type is not stored (inferred, not probed).

## s55 — how often the chunker's unsupported markdown syntax occurs (`spikes/s55-markdown-syntax-census/`)

| Instrument | What it does | Writes |
|---|---|---|
| `census.mjs [--hits]` | Walks `*.md` in the six roots of s51 (symbolic links not followed) and counts setext underlines, `+++` front matter, and `---` front matter closed by `...`, outside fences and front matter. | stdout; kept as `census.out.txt` |

Result: `findings.txt`. 4,488 files (s51's 4,487 plus `CHANGELOG.md`). Setext: 11 underlines in 4 files, 9 meant as headings and 2 not. `+++` front matter: 0 files. `...` closer: 0 files. Recounted with an independent awk scan before commit, and it agreed. That scan's one extra hit, vscode `test.md`, sits under a thematic break and is correctly rejected.

## s58 — D203, why one nest card had a smaller program (`spikes/s58-d203-program-drift/`)

| Instrument | What it does |
|---|---|
| `probe.mjs` | Builds a corpus's program the way `graph-scorecard.mjs run` did before the fix, and counts its files inside and outside the root. |
| `graph-scorecard.mjs run` / `compare` (changed) | `run` records `program_files_hash` and builds its program with `configFilePath`. `compare` refuses cards of one corpus whose programs differ. |

Result: `findings.txt`. One card had 1,337 program files where the others had 1,451, because of the directory `run` was launched from, through the default `typeRoots`. A load hypothesis was refuted by 12 runs under load average up to 76. Reproduced before commit: nest 1,141 against 1,027 by launch directory, and vscode 8,331 either way.

## s56 — D178 fixed, measured on vscode (`spikes/s56-d178-type-only-imports/`)

| Instrument | What it does |
|---|---|
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored with the fix, then compared with the s54 (D218) card (`compare.out.txt`). |

Result: `findings.txt`. Every line is unchanged (agree 210,770, wrong 249, lacks 25,330), with no agreeing pair lost and nothing newly wrong. The unit tests pin the fix; this corpus does not, since the shape moves no scored key on vscode. How often the shape occurs there was not counted.

## s57 — L1 / G05: a field set from a call of a function, measured on vscode (`spikes/s57-l1-field-from-call/`)

| Instrument | What it does |
|---|---|
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored with the change, then compared with the D218 card (`compare.out.txt`). |
| `g05-moved.mjs` | Looks up s52's 891 G05 pairs (tally.mjs's rule, applied after G01–G04) in two cards, and lists the moves across the whole card, new wrong pairs and lost agreeing pairs. Needs the two cards and s52's `why-lacking-pairs.jsonl.gz`. |
| `outside-g05.mjs` | Lists the pairs that moved but are not G05, with s52's record where one exists. |

Result: `findings.txt`. agree +901, lacks −901, wrong 249 unchanged, and no agreeing pair lost. 873 of the 891 G05 pairs now agree. 17 of the 18 that still lack are inherited fields (read from s52's records, not probed). The compare was reproduced before commit, with the patch applied on top of D178.

## s60 — D187 fixed, measured on vscode (`spikes/s60-d187-intersections/`)

| Instrument | What it does |
|---|---|
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored with the fix, then compared with the s54 (D218) card (`compare.out.txt`). |
| `probe.mjs` | What the TypeScript checker resolves `x.tool.run()` to for each intersection shape (`probe.out.txt`). Run from the scratch directory it was written in, which holds its fixture. |

Result: `findings.txt`. wrong 249 → 249. agree 210,770 → 210,769: the one pair is `TerminalLinkResolver.resolveLink → ITerminalBackend.getWslPath`, a `Pick<…> & { backend?: … }` parameter whose old edge agreed by coincidence. The compare verdict is FAIL on that pair. It was accepted under "better no edge than a wrong one", after the parameter's source was read.

## s62 — D188, JSDoc casts in a chain (`spikes/s62-d188-jsdoc-casts/`)

| Instrument | What it does |
|---|---|
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored with the first version of the fix, then compared with L1's card (`compare.out.txt`). |

Result: `findings.txt`. wrong 249 → 249, agree 211,671 → 211,670 (D187's pair `resolveLink → getWslPath`), and nothing newly wrong. The change does nothing on vscode by design; the tests are the evidence. The guard was later narrowed to JavaScript files, which can only restore edges in vscode's `.ts` (inferred, not re-scored).

## s63 — D186 and D192, module augmentation (`spikes/s63-d186-d192-module-augmentation/`)

| Instrument | What it does |
|---|---|
| `src/indexer/__tests__/module-augmentation-edges.test.ts` | The class, interface-overload and function-overload cases, a keep-the-edge guard, and an incremental edit-out/write-back of the block. |
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored with the fix, then compared with L1's card (`compare.out.txt`). |

Result: `findings.txt`. wrong 249 → 249, agree 211,671 → 211,670 (D187's pair only). vscode has 184 `declare module` blocks; 118 rows were stored, all naming the `'vscode'` shim, and no scored call was placed through them. The change does nothing on vscode by measurement; the tests are the evidence.

## s61 — D185 and D222, an awaited receiver with no chain (`spikes/s61-d185-await/`)

| Instrument | What it does |
|---|---|
| `src/indexer/__tests__/awaited-receiver-edges.test.ts` | Seven receivers whose type, or a type above it, has a `then`, a control with none, D222's field, and three incremental runs each compared with a full index. |
| `eval-suite/graph-scorecard.mjs` + `spikes/s61-d185-await/moved.mjs` | vscode re-indexed and re-scored with the fix on L1's code, compared with L1's card (`compare.out.txt`); `moved.mjs` lists every pair that changes bucket. |

Result: `findings.txt`. 0 pairs move in any bucket; wrong 249 → 249. `awaited-sites.txt` lists the 14 `(await name).m(` sites in vscode's `src`, not traced one by one. The change does nothing on vscode by measurement; the tests are the evidence. It was scored on L1's code, before D186–D188 were merged.

## s59 — L2, a type written `ns.T` (`spikes/s59-l2-namespace-types/`)

| Instrument | What it does |
|---|---|
| `src/indexer/__tests__/namespace-type-edges.test.ts` | Ten tests: `ns.T` as a parameter or field annotation, `extends`/`implements ns.X`, re-exports, an alias reached through `ns.T`, a union alias's members, and no edge for a tested or queried receiver reached through a namespace-placed parent. |
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored on 85ca86d + the change, compared with s64's card (`compare.out.txt`; `compare-d218.out.txt` is the first build against d218's). |
| `g09-moved.mjs` | Counts how many of s52's 808 G09 pairs moved. |
| `aq.mjs` + `$T/patches/l2-allqueried.diff` (throwaway, not committed) | Measures the variant that drops every tested or queried receiver, not only those reached through a namespace (`allqueried.out.txt`). |

Result: `findings.txt`. POTENTIAL_CALL agree 212,899 → 213,617 (+718), wrong 249 → 252 (+3), lacks −718, agree lost 0; EXTENDS +24 and IMPLEMENTS +37 agree. 446 of the 808 G09 pairs agree. The scorecard's verdict is FAIL on the 3 newly wrong pairs: two `ICodeEditor.getModel` and one `IEditor.changeDecorations`, all receivers narrowed by `hasModel()`, the class 142 of the baseline's 249 wrong pairs already belong to. The bar was overridden for them by the coordinator, on the user's earlier acceptance of the narrowing class. The all-receivers variant removes 227 wrong pairs and costs 13,565 agreeing ones, and was not shipped. Reproduced by the coordinator from the two cards. Scored without L4 and D223, which landed after 85ca86d; the combined code is scored at the release checkpoint.

## s64 — L3, a class declared in a body (`spikes/s64-l3-class-in-function/`)

| Instrument | What it does |
|---|---|
| `src/indexer/__tests__/local-class-edges.test.ts` | Seven tests: the caller is the function or method around the class, a class expression, two functions with a class of one name, names the class declares, the class not a symbol, and `this`/`super` as the class's own. |
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored, compared with L1's card (`compare.out.txt`). |

Result: `findings.txt`. POTENTIAL_CALL agree 211,671 → 212,899 (+1,228), wrong 249 → 249, lacks −1,228. 1,229 pairs moved lacks → agree; 1,228 of them are among s52's 1,636 G01 pairs, and 408 G01 pairs still lack. The one agree → lacks pair is D187's. Every symbol line is unchanged. A class that is the whole body of an arrow (`() => class { x = this.run(); }`), at the top level and as a class field, gave no edge in a probe, so the wrong `this` the agent suspected was not reproduced.

## s66 — L4, an object type literal in the annotation (`spikes/s66-l4-object-type-literal/`)

| Instrument | What it does |
|---|---|
| `src/indexer/__tests__/object-type-literal-edges.test.ts` | Ten tests: the literal forms that are read, the forms pinned as no edge (index signature, method signature, a name written twice, an intersection or union of literals, an array, a type parameter, `Promise<X>`), and an incremental run. |
| `spikes/s66-l4-object-type-literal/g07-shapes.mjs` | Sorts s52's 515 G07 pairs by where the literal is written, using a backward text search of the source (a heuristic). |
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored, compared with L1's card (`compare.out.txt`). |

Result: `findings.txt`. POTENTIAL_CALL agree 211,671 → 211,736, wrong 249 → 249. 66 pairs moved lacks → agree, 65 of them among the 515 G07 pairs, and the one agree → lacks pair is D187's. About 350 of the 515 reach the literal through another declaration (a member of an interface, an alias, or a local set from a call), which would need the literal's members stored under an owner; that is not done.

## s67 — L6, a chain step that is a call (`spikes/s67-l6-chain-step-return/`)

| Instrument | What it does |
|---|---|
| `sites.mjs`, `classify.mjs` | Find the site of each lacking `URI.toString`/`URI.with` pair with the compiler (587 of 663), and sort the 132 whose receiver chain holds a call by the cause the compiler's declarations show. |
| `probe/` + `edges.sh` | One case per shape, indexed with the build at the time (`edges.out.txt`). |

Result: `findings.txt`. s54's 20 could not be re-identified: s53's per-pair `chain.jsonl` was not kept, a loss of empirical data worth noting. Of the 132, every class but one is a documented limit. The exception is calling a property whose annotation is a function type (11), which is now recorded as a limit in MAST_SPEC. No code changed.

## s68 — L7, L8 and L9 diagnosed (`spikes/s68-l7-l9-diagnosis/`)

| Instrument | What it does |
|---|---|
| `recount.mjs` + `tally-s52.mjs` | Applies s52's 24 exclusive rules to its 25,526 records and keeps those still in s64's lacks (`recount.out.txt`). |
| `callback-classify.mjs`, `outer-decls.mjs`, `g12-classes.mjs`, `outer-recv.mjs` | L7: sort G12's pairs by how the callback's parameter type would have to be found (`g12-classes.out.txt`, `l7-tables.out.txt`). Name-based and syntax-only. |
| `g08-origin.mjs`, `union-families.mjs`, `paren-alias-scan.mjs` | L8: where the union enters the receiver, the alias families, and the aliases written in parentheses (`l8-tables.out.txt`, `union-families.out.txt`, `paren-alias-scan.out.txt`). |
| `l9-split.mjs`, `l9-cascade.mjs`, `site-shape.mjs`, `l9-explain.mjs` | L9: G23 split by receiver shape (`l9-cascade.out.txt`, `l9-explain.out.txt`, `l9-tables.out.txt`). |
| `probe/` + `edges.out.txt` | One case per shape, indexed with the build of the time; the stored edges. The compiler was not run on the probes. |

Result: `findings.txt`, with a ranked 0.5.1 plan in its section 4. No production code. Its first-ranked item, a union alias written in parentheses, was a defect; the author reproduced it and fixed it as D223. Sizes are measured rule counts; gains and wrong-edge risks are inferred, none measured.

## s69 — D223, a union alias in parentheses (`spikes/s69-d223-paren-union/`)

| Instrument | What it does |
|---|---|
| `src/indexer/__tests__/union-several-edges.test.ts` › '… in parentheses (D223)' | The multi-line form and `(A \| B) \| C`; red on the source before the fix (0 of 5 edges). |
| `eval-suite/graph-scorecard.mjs` | vscode re-indexed and re-scored with the fix (`compare.out.txt`, against a card without L3, so its delta is not D223's). |
| `attrib.mjs` | Pairs agreeing with the fix that agree in neither the L3 nor the L4 card (`attrib.out.txt`). |

Result: `findings.txt`. 128 pairs lacks → agree, all `ContextKey*Expr` methods; wrong 249, 0 new; nothing the L3 card agreed on is lost.

## s70 — one hidden row for each file's top-level code (`spikes/s70-one-row-per-file/`)

| Instrument | What it does |
|---|---|
| `top.mjs <before card> <after card>` | Pairs from top-level code, and how other callers' pairs moved (`vscode.out.txt`, `n8n-cli.out.txt`). |
| `wrongtop.mjs <card>` | The wrong top-level pairs, by file. |
| `ask.mjs <dist> <repo> <symbols>` | `mast_callers` from a real server; `STATE` names the index (`ask.out.txt`). |
| `same-name.sql` | Names whose callers are in a file `mast_callers` does not answer for (D331). |

Result: `RESULTS.md`.
