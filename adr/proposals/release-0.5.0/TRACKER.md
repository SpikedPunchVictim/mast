# 0.5.0 — open issues to close before release

Opened 2026-10-14 at the user's request: "I want to get a new version of mast out sooner rather
than later, and would love to have all of these issues taken care of." Every open TypeScript and
Markdown item known on that date is listed here, with where it is recorded and its status. A
defect has its row in `docs/defects/LEDGER.md`; a group of lacking edges is recorded in the
checker-widening spike named. This file is the tracker; the ledger rows and spike findings stay
authoritative and are updated as each item lands.

Work runs as at most three agents at a time, each in its own git worktree off the current HEAD,
handing back a patch. Every resolver change is measured on vscode with
`eval-suite/graph-scorecard.mjs compare` against the previous card, and the bar is: `wrong` does
not rise and no agreeing pair is lost. "Better no edge than a wrong one" still holds.

Status: `open`, `in progress`, `done` (with commit), `deferred` (with reason).

## Markdown

| # | Item | Recorded in | Status |
|---|---|---|---|
| M1 | Setext headings, `+++` and `...` front matter stay unsupported. Measured: 11 setext underlines in 4 of 4,488 files (2 not meant as headings), 0 `+++`, 0 `...`. | s55 `findings.txt`; MAST_SPEC §10.1 | done |
| M2 | Doc chunks share `mast_search` results with code. s01: a named declaration is never displaced (0 of 1,191), but a bare lowercase word on a docs-heavy repo is (2 of 47, post hoc), and 60.5% of the top 10 of 12 real agent queries were docs. Action: say in the tool description how to keep docs out (`language`) or ask for them. A pre-registered stage 2 is not run for 0.5.0. | doc-search-quality `RESEARCH.md`, s01 `findings.txt` | done |
| M3 | eval-suite's markdown check counts 1,894 `.md` files in this repo; the index holds 120. Find why, and whether the check or the walker is wrong. | this file, "M3 finding" | done |
| M4 | A Markdown outline tool: a document's (or a directory's) headings with line ranges and sizes, and its front-matter fields. In grizzly, 326 heading listings and 345 whole-file reads were made with shell tools, and `mast_exports` and the skeleton return nothing for `.md`. | doc-search-quality s02 `summary.txt` | in 0.5.0, narrowed (user decision 2026-10-14, after s03): `outline` of a file or a directory, and `section` by heading path or by an exact line range, with guidance to use them only for files of about 6,000 chars or more. s03 measured the design as first proposed at −74.6% chars on grizzly's replayable reads; the narrowed form is estimated at about +14% there, about 3.7% of all arch reads (inferred). **Built** as `mast_outline` and `mast_section` (MAST_SPEC §9); measured on this repo's TRACKER.md, a 19,144-char file outlines in 1,113 chars |
| M5 | A pointer-sized answer for doc lookups in `mast_search` (a snippet, `max_chars`, or headings and line ranges only). When a session wants a section, mast already costs about what the shell does (S1 4,014 vs 4,892, S7 1,983 vs 2,275) and saves the `sed` call. When it wants a path, a line or a value, mast has no small answer and returns whole chunks. Two of the replay's eight scenarios asked the two tools different questions; see the s02 README correction. | s02 `replay.out`, `README.txt` | deferred to 0.5.1 (user decision 2026-10-14, after s03): a `locate` answer is bigger than the shell's grep in 131 of 137 calls of 300–1,000 chars and wins only above about 4K; redesign from s03 (context lines, broad searches only) |
| M6 | Grizzly-side setup, not mast code: `include_dot_dirs: [".agents"]` (21.0M chars of review-feedback reads that mast cannot see), and a hook or CLAUDE.md steering that reaches Bash (its hook matches `Grep|Glob`, which were never called). Worth it only once M4 and M5 ship. | s02 `summary.txt` | in 0.5.0, narrowed (2026-10-14, after s03): the `.agents` include only, which is the user's grizzly config. The Bash-read nudge in `mast hook` is not built: s03 measured the shell cheaper for most point reads, so steering them to mast would cost more |
| M7 | A worktree gets a mast of its own, with no file watcher per worktree. Measured 2026-10-14: grizzly's committed `.mcp.json` starts `serve --state-dir typescript/.mast` with relative paths. A new worktree has no `node_modules`, so no mast, or no `.mast`, which means a full index and a watcher of its own. Four grizzly `serve` processes were running, two of them with about 22,900 open files each. A subagent in a worktree of this repository queries the main checkout's server (inferred from how the MCP servers are configured). | this file; s02 `summary.txt` (59% of arch chars read in worktrees or scratch clones) | in 0.5.0 (user decision 2026-10-14). **Built** (ADR 022): a worktree's server builds its own index and does not watch, even with `--watch`; live check `worktree-index` s02. Launch command: a global install, documented in the README (user's choice, 2026-10-14); grizzly's `.mcp.json` is the user's to change. Open: subagents served by the parent's server. Spike `worktree-index` s01 (nest): a cloned index caught up in a worktree equals a full index, but took 8.4 s against 6.5 s for a full index, because every mtime changes on checkout. Seeding needs a content-hash skip first |
| M8 | A `PreToolUse` nudge on Bash. `mast setup` installs the search hook on `Grep\|Glob` only (`src/cli/setup-plan.ts`), so a session that searches with `grep -r`, `rg` or `cat` is never steered. Proposed narrowly: fire only for a recursive grep or `rg` on an identifier, and for `cat` of a large `.md`; never for `sed -n`, `awk` or a small read, which s03 measured cheaper in the shell (M6). | user question 2026-10-15 | deferred to 0.5.1 (user decision 2026-10-15): a spike first, to measure whether the nudge saves time and tokens at all, by replaying grizzly's recorded Bash calls through the proposed matcher and pricing each matched call against the mast answer it would steer to. Built only if the spike shows a saving |

## TypeScript — open ledger rows

| # | Item | Status |
|---|---|---|
| D178 | A value the file declares is read as the type-only import of the same name (S1). | done |
| D185 | `(await x).run()` on a type with a `then` read as that type, no chain (S1). | done, with its sibling D222 |
| D186 | A method a module augmentation adds to a class is not seen (S1). | done |
| D187 | `Omit<A,'k'> & { k: B }` read as `A` for `k`, parameter and field (S1). | done |
| D188 | A JSDoc `@type` cast inside a chain in a `.js` file is ignored (S1). | done |
| D192 | An overload a module augmentation adds to a function is not seen (S1). | done |
| D203 | A scorecard run can build a smaller reference without saying so (S2). | done |
| D203b | The product's checker pass (`src/graph/checker-resolver.ts`) builds its program from parsed options without `configFilePath`, as the scorecard did, so its `@types` may depend on the directory mast is launched from. Reproduced with the CLI and fixed as D221. | done |
| D210 | `descriptors.SyncDescriptor0<T>` in a signature is not read; needs the named type's own file ("stage 9b") (S3). | closed: already fixed by stage 9b (`244b8ee`, 2026-10-13; s48, vscode +420 agree, wrong unchanged). The tracker and ledger were not updated then; found 2026-10-14 |

## TypeScript — lacking edges on vscode (25,330 after D218)

Group sizes are from s52 (before D218, which moved 196). "Probe" means a small project reproduces
the cause.

| # | Group | Pairs | Recorded in | Status |
|---|---|---|---|---|
| L1 | A field set from a function call (G05) | 891, probe | s52, s57 | done: 873 of 891 agree (+901 overall, wrong unchanged). Left: 17 inherited fields; initializers that write a name in their arguments are deliberately not read |
| L2 | `ns.T` annotations and `extends ns.X` | 808, probe | s52, s59 | done (s59): 446 of 808 agree (+718 overall, EXTENDS +24, IMPLEMENTS +37, agree lost 0). Wrong 249 → 252: three `hasModel()`-narrowed receivers, accepted as the narrowing class. Left: 362, led by `IActiveCodeEditor.getSelections`/`getPosition`/`getSelection` |
| L3 | A class declared inside a function | 1,636, probe | s52 | done (s64): 1,228 of 1,636 agree, and wrong is unchanged. 408 remain: `this`/`super` of the local class (which would need it as a symbol, a product decision), generic returns and callback parameters |
| L4 | An object type literal | 515, probe | s52 | done (s66), extractor only: a literal written in the annotation of a parameter, a field or a constructor parameter property is read. 65 of 515 agree, and wrong is unchanged. About 350 reach the literal through another declaration and need its members stored under an owner; `{…} | undefined` is not read. Both are left for 0.5.1 |
| L5 | A top-level constant's initializer (G06). MAST_SPEC says it is deliberately not read; changing that is a decision, not a fix. | 836, probe | s52; MAST_SPEC ~2942 | deferred to 0.5.1 (user decision, 2026-10-14). The caller would be a top-level constant that is not a function, and such a constant has no symbol (MAST_SPEC, the symbol table: "Everything else at top level" is a `block`). Giving it one adds a symbol kind that search, `mast_exports` and the skeleton would show, and that is too wide a change for this release. Borrowing the same-named interface's row as the caller would match the scorecard key, but it names the wrong caller, so it was rejected. 817 of the 836 are `createDecorator` (604 + 213 in the copilot copy) |
| L6 | D218's remaining 20: a chain step whose return type is not stored | 20, inferred | s54 | diagnosed (s67), no code. The 20 could not be re-identified, because s53's `chain.jsonl` was never committed. Of the 663 lacking `URI.toString`/`URI.with` pairs, 132 have a call in the receiver chain, and none of the five steps s54 named is a store defect. They fall under documented limits: inferred return 37, generic `T` 27, namespace function 14, union 13, and `let`/destructured roots 15. One shape was undocumented: calling a property whose annotation is a function type (11 pairs, at most about 7 gain). It is recorded as a limit in MAST_SPEC for 0.5.0 and is a 0.5.1 candidate |
| L7 | Callback parameters | 3,627, no probe | s52, s68 | diagnosed (s68), deferred to 0.5.1. 3,620 pairs still lack. A probe of 31 shapes confirms nothing stores a callback parameter's contextual type; an annotated parameter and `await` work. Sub-shapes (name-based upper bounds): array-style callbacks 1,455 (506 on a written array type), `Event<X>` listeners 492, a callee that declares a function-typed parameter 439 + 161, object-literal arguments 218, generic or `accessor.get` 634. Needs function-typed parameter signatures and `Event` type arguments stored; generic inference stays out |
| L8 | Unions | 2,516, no probe | s52, s68 | diagnosed (s68), deferred to 0.5.1. 2,513 pairs from 866 sites still lack; 56% is the 16-member `ContextKeyExpression` alias. F1, a union alias in parentheses, was a defect and is fixed in 0.5.0 (D223). F2, a union reached through a property, an element or a declared union return, has no edge: 1,197 pairs. 570 sit under a narrowing test and stay lacking by design |
| L9 | G23 "declared", cause unknown | 1,265 | s53, s68 | diagnosed (s68), deferred to 0.5.1. G23 is now 3,857 pairs (D218 moved 188). Named causes: `let`/`var` 685 (a deliberate refusal), for-of 472, element access 389, namespace imports 564 (the `ns.T` part is L2's cause and partly landed with it), `const that = this` used across a function 158 (a new cause), `as C` constants 124. About 415 remain unexplained; s53's db-side rows could not be recomputed, so its 1,265 was not reproduced as a set |

L7–L9 need type inference or a diagnosis first. Decided 2026-10-14 (the user agreed to the
recommendation): code freezes once D185–D192, D210 and L2–L6 are closed. Amended 2026-10-14 by the user: M4–M7 (Markdown outline and section, a pointer-sized doc answer, the Bash hook, and worktrees) are added to 0.5.0. L7–L9 are diagnosed, not
fixed, for 0.5.0, and deferred to 0.5.1 with what was learned recorded here.


## M3 finding

**Question.** `eval-suite/markdown-boundaries.mjs .` reported 1,894 `.md` files; a research note said 126 tracked, 120 indexed by mast, about 9,151 under `integration/results/`. Which files does the check walk that mast's walker does not, and the reverse?

**Verdict.** No bug in mast's walker. The numbers fit once they are split. The check walks 1,774 files that mast never indexes; mast walks none that the check misses. Whether the check should narrow is a judgement call (below), not a correctness defect.

### Counts (all derived 2026-10-14, branch `feat/include-dot-dirs`)

| Set | Count | How |
|---|---|---|
| check's walk | **1,897** | `node eval-suite/markdown-boundaries.mjs . --out <scratch>` prints `1897 md files, 0 differ`; a replica of `markdownFilesUnder` (skips only `node_modules` and `.git`, no symlinks followed) gives the same 1,897 |
| mast's walk | **123** | `node dist/cli/index.js walk . --files --json`, 231 files in all, filtered to `.md` |
| git-tracked `.md` | **129** | `git ls-files '*.md'` |
| `.md` under `integration/results/`, any depth | 9,151 | `find integration/results -type f -name '*.md'` |
| ...of those, outside a nested `node_modules` | 1,768 | same, with `-not -path '*/node_modules/*'` |

The 126, the 120 and the 1,894 did not reproduce: I get 129, 123 and 1,897. Each is 3 or 6 away. The 1,894 vs 1,897 gap was seen in two runs of the same check on the same day; `integration/results/` is gitignored and holds run output, so the check's file count is not stable between runs. I did not find which 3 files differ and did not look for a cause.

### Grouped difference (check minus mast = 1,774; mast minus check = 0)

| Group | Files | Reason |
|---|---|---|
| `integration/results/**` | 1,768 | excluded by `mast.config.json` (`integration/results/**`); also gitignored (`integration/.gitignore: results/`), 0 tracked. The check skips only `node_modules`, so it reads them. A further 7,383 under nested `node_modules` (9,151 - 1,768) are skipped by both |
| `.history/**` | 6 | dot directory not listed in `include_dot_dirs` (only `.agents` is). Deliberate: ADR 018 says `.history` holds "editor-saved copies of files already indexed" and indexing them would duplicate declarations. All 6 are tracked |
| symlinks | 0 | none among the `.md` files |
| other | 0 | |

Sum: 1,768 + 6 = 1,774; 123 + 1,774 = 1,897. Tracked 129 = mast's 123 + the 6 `.history` files, so every tracked `.md` is indexed except `.history`. `.agents/README.md` is walked, as `include_dot_dirs` says. `.claude/` (untracked) contains no `.md` at depth.

Reconciling the original claim: 120/126 are the repo proper (123/129 today). 9,151 is every `.md` under `integration/results/` including nested `node_modules`. The 1,894 is 123 + 1,768 + 6 +/- drift.

### Walker check

I looked for `.md` files that the config says to index but the walker drops. There are none. Every non-excluded, non-dot-dir `.md` is in mast's list. The only tracked `.md` mast skips are the 6 `.history` ones, and ADR 018 records that choice.

### Does the check read files mast never indexes?

Yes: 1,774 of its 1,897 (94%). `eval-suite/markdown-boundaries.mjs` documents "Walks every `.md` file under each root, outside `node_modules` and `.git`", so this matches its stated contract. The header says it compares the chunker with a reference reading; it does not say it mirrors mast's walk. Walking extra files is not wrong in itself.

Two things make it worth deciding on purpose:
1. **Unstable corpus.** 1,768 of the files are untracked run output in a 5.2 GB directory. A result of "0 differ" on `.` depends on whatever the last integration run left there (1,894 then 1,897).
2. **Unrepresentative sample.** 93% of the files are `integration/results/` output (1,768 of 1,897), so a pass on `.` says mostly that the chunker agrees with the reference on that corpus. Only 123 files are what mast serves.

### Proposal (not implemented)

Pick one of these; I lean to (a):
- (a) Keep the broad walk, and report the split: print `N md files (M in mast's walk)` and exit status on the mast subset separately. Needs a mast-walk list, which `mast walk --files --json` gives without building an index.
- (b) Default to mast's walk (`mast walk <root> --files --json`, `.md` only), with `--all` for the current behaviour. This honours `exclude_patterns` and `include_dot_dirs` but couples the suite to the CLI and to `dist/`.
- (c) Leave as is and document that `.` includes untracked `integration/results/`.

If (a) or (b) is taken, the README in `eval-suite/` and the header comment need the same edit, and `eval-suite/__tests__/suite-rule.test.mjs` should not need changing (nothing is written outside `eval-suite/out/`).

### Ledger row

None proposed: neither side is defective. If (c) is chosen and a later "0 differ" is quoted as evidence about the indexed markdown, that would be an instance of S-F (absence treated as evidence) and would earn a row then.

### Not checked
- Which 3 files account for 1,894 vs 1,897, and when they appeared.
- Whether the 1,768 `integration/results/` files are mostly cloned README/docs content (a possibly useful corpus) or generated reports; I did not sample them.
- The 126/120 figures' origin.

### Commands (scratch in `$T/m3/`, the session's scratch directory)
```
env -u FORCE_COLOR NO_COLOR=1 node dist/cli/index.js walk . --files --json   # total_files 231, 123 .md
git ls-files '*.md' | wc -l                                                 # 129
node eval-suite/markdown-boundaries.mjs . --out <scratch>/out.json          # 1897 md files, 0 differ
find integration/results -type f -name '*.md' | wc -l                       # 9151
find integration/results -type f -name '*.md' -not -path '*/node_modules/*' | wc -l   # 1768
git check-ignore -v integration/results/x.md                                # integration/.gitignore:1:results/
LC_ALL=C comm -13 mast.s check.s | wc -l                                    # 1774; comm -13 check.s mast.s -> 0
```

### M3 decision (2026-10-14)

Option (c): the check keeps its broad walk, and `eval-suite/README.md` now says what it covers.
The concern in the finding, that a pass on `.` says little about the files mast serves, does not
hold. mast's walk is a subset of the check's (the reverse difference is 0), so 0 differing files
over 1,897 implies 0 over the 123 indexed. The broad walk only adds coverage. Reproduced before
deciding: 129 tracked `.md` files, 6 of them under `.history/`, and 1,768 under
`integration/results/` outside `node_modules`. The 1,894 → 1,897 drift is consistent with three
`.md` files committed today (`RESEARCH.md`, `doc-search-quality/EVAL.md`, this tracker). That is
inferred from timing, not checked file by file.

## Release gate — after the last code change, before the version bump

Asked for on 2026-10-14: "before we release, we should do a bug-hunt, and ensure that the
scorecards still look good, and we're not regressing through our changes". These run once the
items above are closed or deferred. Any code change they cause re-opens R1.

| # | Item | Status |
|---|---|---|
| R1 | Regression scorecards at the release commit. Each corpus is compared twice, against the committed baselines (`eval-suite/baselines/`: mast, n8n-cli, n8n-core, shapes, made 2026-10-11/12) and against the resolver as it stood before this tracker (0180a1c, built in a worktree and scored with the current scorecard, so only the resolver differs). vscode is also compared with the D218 card. nest gets a fresh pair, because D203 changed its program. The bar on every corpus is no new wrong pair and no agreeing pair lost, except moves already accepted and recorded (D187's one pair). Baselines are regenerated and committed afterwards. | done 2026-10-15, at 65159e1, release build in a worktree. Every verdict is identical to the run at c447cc2. PASS: shapes (baseline and before), nest, n8n-core and n8n-cli against 0180a1c. vscode against 0180a1c and the D218 card: 1 agreeing pair lost (D187's accepted `resolveLink → getWslPath`) and 3 newly wrong (the `hasModel()`-narrowed pairs L2 accepted, `checker-widening/EVAL.md` s59); against the D223 card the same 3 only. mast against the baseline and 0180a1c: 0 lost, 0 newly wrong, 3 newly unjudged, all edges inside `spikes/s14-namespace-members/fixture/`, which mast's tsconfig does not include. n8n-core and n8n-cli against the old baselines: "not comparable" (the compiler's program holds 3,119 vs 3,048 and 9,589 vs 9,480 files on the same corpus at 9d9e9bf9). Baselines regenerated from the release-build indexes (label "0.5.0 release (65159e1)"), each comparing PASS against its R1 card. Cards and comparisons kept in `$T/r1/`, the c447cc2 run in `$T/r1/at-c447cc2/`. Re-opened by round 2 of R4, which changed the scorecard (D248–D252) and, outside the graph code, serve, config, the CLI and the Markdown heading text: every card re-scored with the new scorer over the same indexes, mast re-indexed with both builds because its tree is this checkout (`$T/r1v2/`). Every verdict is as above, and the failing keys of vscode are byte-identical to the first run's; on all six corpora the two sides scored the same files (87, 114, 1,281, 156, 1,758 and 9,830) with no repeated key gaining a row. Baselines regenerated with the new scorer, which records the files scored, so the old ones are refused (label "0.5.0 release (graph code as at 65159e1)"; mast from the re-index of this tree), each PASS against its card |
| R2 | `replay-check.mjs`: an incremental run over real commits still equals a full index. | done 2026-10-15: PASS on this repository and nest, 100 commits each, at 65159e1 (`$T/r1/replay-*.json`) and again with the round-2 fixes built (`$T/r2v2/replay-*.json`) |
| R3 | `markdown-boundaries.mjs` on the six roots: still 0 differing files. | done 2026-10-15, at 65159e1: 0 differing files on all six roots (vscode 342, n8n 583, nest 44, directus 96, this repository 1,900, grizzly arch 1,614). Output in `$T/r3/` |
| R4 | Bug hunt: adversarial reviews of the release diff (v0.4.1..release), briefed from the questions in `docs/defects/SHAPES.md`, one per area: (a) extractor and resolver, (b) checker pass, scorecard and eval-suite, (c) CLI, MCP and the claims in README, CHANGELOG and MAST_SPEC checked against the code. Every finding is reproduced before it is filed. Fixes re-open R1. | done. Reviews (a), (b), (c1) and (c2) filed D225–D247. All are fixed except D228–D232, which the user deferred to 0.5.1. c1's finding that the watcher's reconciliation starts a second full run at startup was not reproduced, on a 4,019-file repository or on vscode (no watch batch on either; `$T/c6/NOTES.txt`). Round 2, at 65159e1, before any release commit (the user: "we must do the bug-hunt before we commit this"): three reviews of the fixes since 4af5ac9, H(a) resolver and markdown, H(b) the scorecard, H(c) CLI, serve and docs, filed D248–D264, every one reproduced by the coordinator. Fixed for 0.5.0: D248 (the cycle part), D249–D252, D256, D258–D264; D258 and D259 were regressions of D247 and D246, D248 of D225 and D256 of D245. Deferred to 0.5.1 by the user: D253, D254 (`export *` shadowing, none in nest, directus or n8n), D255, D257 (heading requests). None of the round-2 findings occurs in the R1 corpora: the release indexes hold no RE_EXPORTS cycle and every before/after pair scored the same files |
| R5 | `pnpm gate` at the release commit, and the CHANGELOG checked line by line against the ledger. | done 2026-10-15: the CHANGELOG audited against the ledger by a delegated agent (six corrections, eleven missing entries added), then corrected for D262, which the audit missed because it read the ledger and ran nothing; the round-2 fixes added. `pnpm gate` exit 0 with the round-2 fixes (3,123 tests) and again at the version bump. R3 was not re-run after round 2: the one Markdown change, D256, alters heading text, and `markdown-boundaries` compares the lines headings are on (D245's row), so it cannot move (inferred, not measured) |
