# 0.6.0 — work deferred from 0.5.0, and what is still open

Assembled 2026-10-15 at HEAD `e5c1d00` (`chore(release): 0.5.0`). This is an **enumeration**, not a
plan: no priorities, estimates or order are set here. Where the spike that diagnosed an item ranked
it, the ranking is quoted as the spike's, not as this file's.

No reference in this file, or in any other, carries a line number. Rows are added at the top of
`LEDGER.md`, so a line number is wrong within a day of being written: all nineteen this file was
assembled with had drifted by 2026-10-15, and not one of them still pointed at what it named — the
row for D260 sat at 49 and was cited at 43, which held D265 (D270). Cite a ledger row by its ID, and
anything else by its qualified path, its heading, or the name of its class or function.

> **Renumbered 2026-10-15, before any of it was built.** Every item below was deferred to "0.5.1",
> and that is still how the decisions that deferred them read — `adr/022-2026-10-14-worktree-index.md`,
> the `release-0.5.0` tracker, the s68 `findings.txt`. Those are dated records and are left as they
> stand; the `Status` column quotes them verbatim. The release they now point at is **0.6.0**,
> because the resolver widening in §1 stores call edges that were not stored before, so it changes
> what `verified_callers` and `mast_rename_impact` return. That is a feature, not a patch, and the
> version was raised when it entered scope. Nothing else about the list changed.

## How the list was assembled

Every line below was found by one of these, and each hit was opened:

1. `grep -rn "0\.5\.1" adr docs FINDINGS.md CHANGELOG.md README.md MAST_SPEC.md`. Hits are only in
   `adr/` (ADR 022; `release-0.5.0/TRACKER.md`; `checker-widening/EVAL.md`; the s68 `findings.txt`).
   `FINDINGS.md`, `CHANGELOG.md`, `README.md`, `MAST_SPEC.md` and `docs/` contain no 0.5.1 text, so
   nothing is recorded there as deferred.
2. Every `docs/defects/LEDGER.md` row, its "Fix + pin" cell (column 9) read with `awk` on `|`, and
   checked for `OPEN`, `in part`, `still open` and `unpinned`. Ten rows have escaped `\|` in a cell
   and so do not split cleanly; they were checked by whole-line grep, which found D199 and D202
   (both fixed, unpinned) and nothing else open.
3. ADR 021 "Not decided here" and ADR 022 "Not decided here", each read in full from its heading.
4. The known items the brief names, each located (see the "Confirmed present" column).
5. The ranked 0.5.1 plan in `checker-widening/spikes/s68-l7-l9-diagnosis/findings.txt` §4, read in
   full, because the 0.5.0 tracker summarises it and drops some ranks.

The shell was zsh, where unquoted `--include=` globs fail; the greps were run under `bash -c`.

Status values: `open` (nothing in the tree closes it). For the "fixed, unpinned" table, `open` means
the fix exists and no test pins it. Items listed as `open` with a note that a 0.5.0 tracker row says
`done` are in §4 as conflicts; the ledger is treated as authoritative, as the 0.5.0 tracker's own
header says.

## 1. Resolver (TypeScript)

| # | Item | Confirmed present in | Status |
|---|---|---|---|
| R-1 | D178 residual: a value the file declares is read as the type-only import of the same name. The extractor does not record type-only imports, and the writer does not say it either. | LEDGER.md, D178, Fix cell "OPEN … Unpinned" | **fixed 2026-10-14** — pinned by `member-call-chain-edges.test.ts`; the residual is recorded in the ledger row |
| R-2 | D185 residual: an awaited receiver with no chain. The extractor drops the `await` before any type is known. | LEDGER.md, D185 | **fixed 2026-10-14** — pinned by `awaited-receiver-edges.test.ts`; residual in the ledger row |
| R-3 | D186: a method a module augmentation in another file adds to a class is not seen. The walk reads the owner's rows in the owner's file only. | LEDGER.md, D186 | **fixed 2026-10-14** — pinned by `module-augmentation-edges.test.ts` |
| R-4 | D187 residual: a destructured parameter annotated with an intersection, and a parameter or field typed that way. | LEDGER.md, D187 | **fixed 2026-10-14** — pinned by `intersection-retyped-member-edges.test.ts` |
| R-5 | D188 residual: a JSDoc cast written inside the chain itself, and a constant whose `@type` comment sits before its declaration. | LEDGER.md, D188 | **fixed 2026-10-14** — pinned by `local-binding-chain-edges.test.ts` |
| R-6 | D192: an overload a module augmentation adds to a function is not seen. | LEDGER.md, D192, Fix cell "OPEN" | **fixed 2026-10-14** with R-3, pinned by the same test |
| R-7 | D203 residual: the scorecard's reference size varies between runs over one corpus. Filed here because its fix sits in the same rule. | LEDGER.md, D203, Fix cell "OPEN" | **fixed 2026-10-14** — `programOptions` sets `configFilePath` and `compare` refuses two programs; the residual card question is §4 SC-7, still open |
| R-8 | D181 residual: `.mjs` and `.cjs` are not covered, since `languageFromExt` calls them TypeScript. | LEDGER.md, D181, "(unpinned)" | **fixed 2026-10-14** — `.mjs`/`.cjs` covered 2026-10-18, pinned by `module-extension-language.test.ts` |
| R-9 | D253: the D189 rowless check in `resolveThroughStarChain` is the arm of D242 that was not fixed. | LEDGER.md, D253, Fix cell "OPEN"; 0.5.0 TRACKER R4 row says deferred to 0.5.1 by the user | **fixed 2026-10-15** — the 0.5.1 deferral was overtaken by the fix recorded in D253 |
| R-10 | D254: `mast_rename_impact` lists star barrels for a name they shadow (`queryBarrelExports`). | LEDGER.md, D254, Fix cell "OPEN"; TRACKER R4 row | **fixed 2026-10-15** — the deferral was overtaken by the fix recorded in D254 |
| R-11 | L1 left: 17 inherited fields. Initializers that write a name in their arguments are deliberately not read. | 0.5.0 TRACKER, lacking-edges table, row L1 | open (no 0.5.1 decision recorded) |
| R-12 | L2 left: 362 pairs, led by `IActiveCodeEditor.getSelections` / `getPosition` / `getSelection`. | 0.5.0 TRACKER, row L2 | open (no 0.5.1 decision recorded) |
| R-13 | L3 left: 408 pairs. `this` and `super` of a local class (a product decision), generic returns, callback parameters. | 0.5.0 TRACKER, row L3 | open (no 0.5.1 decision recorded) |
| R-14 | L4 remainder: about 350 pairs reach an object type literal through another declaration and need its members stored under an owner. `{…} \| undefined` is not read. | 0.5.0 TRACKER, row L4: "Both are left for 0.5.1" | open, deferred to 0.5.1 |
| R-15 | L5: a top-level constant's initializer (G06), 836 pairs, 817 of them `createDecorator`. Needs a symbol kind for a constant, which the tracker calls too wide for 0.5.0. | 0.5.0 TRACKER, row L5; user decision 2026-10-14 | open, deferred to 0.5.1 |
| R-16 | L6 remainder: 20 pairs. Calling a property whose annotation is a function type (11 pairs, at most about 7 gained). | 0.5.0 TRACKER, row L6: "a 0.5.1 candidate" | open |
| R-17 | L7, callback parameters: 3,620 pairs. Needs function-typed parameter signatures and `Event` type arguments stored. Generic inference stays out. | 0.5.0 TRACKER, row L7; s68 `findings.txt` §5 | **done 2026-10-18/19 for the five stages** — D314 (D), D315 (A, the written-array receiver), D316 + D319 (E, same file + cross file), D317 (P), D318 + D320 (O, inline + named/compound). The split of the unread half is measured in `spikes/s68-l7-l9-diagnosis/findings.txt` §6. Not read: A's receivers the rule does not bind (a local, a dotted name, a call result), P's call-result receivers, E's getter and implemented-interface forms, and O's nested and non-argument literals. Generic inference stays out (R-29). Measured on a vscode re-index scored against the `s64` card (2026-10-19): 1,253 of the 3,620 L7 pairs now agree (A 370, D 201, E 414, G 21, M 74, O 129, P 23, V 21), and no pair that agreed was lost after D321 |
| R-18 | L8, unions: 1,197 pairs where a union is reached through a property, an element or a declared union return (F2). 570 sit under a narrowing test and stay lacking by design. | 0.5.0 TRACKER, row L8; s68 §5 | **done 2026-10-19 for F2** — R-23 landed as D322: a chain that ends on a union alias stores one edge per member (`one of N`) for a property, a declared return and a local from either; a tested or queried receiver stores none, as for a written union. Not read: an imported or top-level constant annotated with the union (123 of the 1,197; the constant receiver is L9's rule) and a union mid-chain whose members do not write the next member identically |
| R-19 | L9, G23 "declared": 3,857 pairs. Named causes listed in the tracker; about 415 unexplained. | 0.5.0 TRACKER, row L9; s68 §5 | **partly done 2026-10-18** — R-20 (`that = this`), R-21 (`as C`), R-24 (namespace import chains, NS-T and NS-H) and R-27 (element and for-of receivers) landed. Remaining: NSC, a chain into a namespace block's own members (253), which needs a symbol kind for the namespace and its constants — the same decision L5 waits on (R-15); about 415 pairs unexplained; let/var 685 and narrowing 570 stay lacking by design (R-30) |
| R-20 | s68 §4 rank 2, L9-THIS: `const that = this` used across a function boundary. | s68 `findings.txt` §4, rank 2 (158 pairs, risk "low") | **done 2026-10-18** — a `this` in a constant's expression is read where the constant is declared, so a nested function's own `this` no longer refuses it; a constant declared inside such a function still stores no edge. Pinned by `local-binding-chain-edges.test.ts` › 'a constant set from `this` (R-20)', 9 of 11 red first. Measured on n8n `9d9e9bf9` against a card built from `22ed4fc` in the same session: `packages/cli` 98 pairs `lacks -> agree`, none newly wrong; `packages/core` unchanged. The shapes fixture gained `packages/this-constant` |
| R-21 | s68 §4 rank 3, L9-CAST: `const x = e as C` constants. | s68 §4, rank 3 (124 pairs, "low") | **done 2026-10-18** — `const x = e as C` is read as `C`, pinned by `local-binding-chain-edges.test.ts` (`cast_type`); measured on the four baselines: n8n `packages/cli` gains 1 pair, `lacks -> agree`, and `mast`, `shapes` and `packages/core` gain no scored pair and lose none. A cast followed by a member chain, a union cast and a qualified `ns.C` are not read |
| R-22 | s68 §4 rank 4, L7-E: `Event<X>` listener callback parameter. | s68 §4, rank 4 (492, "low") | **done 2026-10-18** — D316 reads the member's type argument when the owner is the caller's own file; D319 reads it when the owner is another file, from the owner row's `SymbolFields.events` (no schema bump). Measured: `shapes` +5 agreeing `POTENTIAL_CALL` for D316 and +2 for D319, nothing wrong or newly lacking; `mast` +9 and +5; the two n8n cards' judgments identical in every bucket, though not comparable because the prepared program holds a different file set. Not read: a getter, a member declared only on an implemented interface, an inherited member, a union type argument, an aliased `Event`, and a receiver whose type is not written |
| R-23 | s68 §4 rank 5, L8-F2: a union at the end of a chain (declared union return, property, local constant from a call). | s68 §4, rank 5 (1,197, "low-med") | **done 2026-10-19** — D322: `resolveThroughTargets` returns every member's declaration when the chain's last row is a union alias (`everyMemberAbove`, deduped), and the caller stores them in `callToSeveral`, which already emits `(one of N)` and keeps the narrowing refusal. Pinned by `union-chain-edges.test.ts` (five tests, red first: a property, a declared return and a local from one against the directly annotated control; a member lacking the method; two members sharing a declaration; a tested receiver storing none beside an untested one storing both; and an incremental run where the alias changes in a third file). Measured: `mast` +5 agreeing `POTENTIAL_CALL`, `shapes` unchanged, both pass; n8n `packages/core` and `packages/cli` moved no judged pair (the cards are still not comparable — the program file set differs); vscode against the card from before this change: 806 agreeing `POTENTIAL_CALL`, 0 wrong, 0 lost, no unjudged — a pass |
| R-24 | s68 §4 rank 6, L9-NS: namespace imports, `ns.T`, `ns.Cls.m()`, `Ns.flag.m()`. Shares work with G09. | s68 §4, rank 6 (564, "low") | **done 2026-10-18 for NS-T and NS-H** — a qualified annotation `ns.T` already resolved; a chain whose head is a namespace import is now read: `ns.Cls.s()`, `new ns.X().m()`, `const x = new ns.X()`, `ns.holder.tool.run()` and `ns.flag.run()`, placed by the namespace's module. Pinned by `local-binding-chain-edges.test.ts` › 'a chain whose head is a namespace import (R-24)', four of four red first. Measured: the shapes fixture gains two pairs (`lacks -> agree`); on n8n `9d9e9bf9` no pair moved in either package and none became wrong. Not read: NSC, a chain into a `namespace` declaration's own members (`Ns.flag.m()` where `Ns` is a `namespace` block), which needs a symbol kind for the namespace and its constants — the same data decision L5 waits on |
| R-25 | s68 §4 rank 7, L7-D: callback parameter of a method or function that declares a concrete function-typed parameter. | s68 §4, rank 7 (439 + 161, "low-med") | **done 2026-10-18** — D314, both halves: a declaration's parameters are stored on its symbol row (`SymbolFields.params`) and the callback is placed from the declaring file's scope; a chain from the parameter stores nothing. Measured: `shapes` +29 agreeing `POTENTIAL_CALL`, +5 `PARENT_OF`, 2 lacks by design; `mast` +52; n8n `packages/cli` +42, all `lacks -> agree`, nothing lost or newly wrong. Not read: an inferred type parameter (R-29), a union or object-type annotation, a destructured or defaulted callback parameter. A regression the vscode re-index found — the deferred callback's re-walk lost the parameters of the functions around it — is D321, fixed and pinned in the same test file |
| R-26 | s68 §4 rank 8, L7-A: array-style callbacks with a written array outer receiver. | s68 §4, rank 8 (506; 1,455 if the outer receiver is itself resolved through chains) | **done 2026-10-18 for the written-array half** — D315 binds the function passed at the first position of the element-callback methods when the receiver's annotation writes a plain array on a parameter, a field or a constructor parameter property; `reduce`, `Map.forEach` and `Set.forEach` are excluded. Measured: `shapes` +6 agreeing `POTENTIAL_CALL`, one lacks by design; `mast` +3; n8n unchanged (its element callbacks are on call results or arrays of strings). The split instrument measures 408 of the 1,455 vscode pairs read by this rule's condition; the other 1,047 are a receiver it does not bind or does not read — local with no annotation 300, dotted 195, call result 194, untyped field 79, name not found 67, local with an annotation 65, inherited field 39, non-array type 31, `reduce` 26, parameter with no annotation 19, element access 15, an element naming no class 12, and 5 other forms |
| R-27 | s68 §4 rank 9, L9-ELEM/FOROF: element-access and for-of receivers. | s68 §4, rank 9 (861, "low") | **done 2026-10-18** — `a[i]` and `for (const x of xs)` are read as the element the annotation writes (`T[]`, `readonly T[]`, `Array<T>`, `ReadonlyArray<T>`), on a parameter, a field, a constructor parameter property or a loop's array. Pinned by `local-binding-chain-edges.test.ts` › 'an element of a written array type (R-27)', 13 of 13 red first. Measured on n8n: `packages/cli` 12 pairs `lacks -> agree`, `packages/core` unchanged, neither newly wrong. Elements whose type is not written (a local, a call's return, a generic) are not read; they are part of the 861 |
| R-28 | s68 §4 rank 10, L7-O/P: object-literal argument, and `then()`. | s68 §4, rank 10 (218 / 145, "med") | **done 2026-10-18/19** — D317 reads a `.then` callback from a written `Promise<X>`; D318 reads a function written under a property of an object argument whose parameter is an inline type literal; D320 adds a named type the calling file declares, an intersection's literal parts, a union every member agrees on, and the cross-file half from `params[].properties` and `SymbolFields.properties`. Measured: P `shapes` +2 and `mast` +10; O `shapes` +4 then +12 and `mast` +7 then +17; nothing lost or newly wrong on any card; n8n judgments identical, not comparable. Still not read: P's call-result receivers (77 of 145 split pairs); O's nested literals, non-argument positions, `new` arguments, method-signature properties and an alias of another name (62 of 218) |
| R-29 | s68 §4, not recommended: L7-G/V/N2 generic callbacks and `accessor.get(IFoo)`, about 634 pairs, "high" risk, "not recommended before a generics design". | s68 §4 | open, not recommended by the spike |
| R-30 | s68 §4, deliberate refusals: L9-LETVAR (685) and L8 narrowing (570). Listed only so the reader knows they are not in the plan. | s68 §4 | not a work item |
| R-31 | D268: the other caller of `filesBehindStars`, `constantOfTheName`, flattens the star closure and takes a constant thereunder only when the name has exactly one exporter among all the files behind the stars — no depth, no shadowing, so a constant the nearer file exports resolves to nothing. Found 2026-10-15 while fixing D253; `constantTypeOf` shares the helper and the shape. | LEDGER.md, D268 (added 2026-10-15; not in the assembly sweep) | **fixed 2026-10-15** — both arms |

D253 and D254, listed at R-9 and R-10, were **fixed 2026-10-15** — see their rows in
`docs/defects/LEDGER.md` for the pins, which are in `src/indexer/__tests__/reexport-shapes.test.ts`.
Both were the same shape (S-05): D242's shadowing rule, applied to the resolver's candidate query
and missing from the other arm of that walk and from the read tools' barrel listing.

Not in the 0.5.1 list: s68 §4 rank 1, L8-F1 (a union alias in parentheses), was fixed as D223 in
0.5.0 (LEDGER.md, D223).

## 2. Markdown

| # | Item | Confirmed present in | Status |
|---|---|---|---|
| MD-1 | M5: a pointer-sized answer for doc lookups in `mast_search`. A `locate` answer is larger than the shell's grep in 131 of 137 calls of 300–1,000 chars and wins only above about 4K. Redesign from s03 (context lines, broad searches only). | 0.5.0 TRACKER, row M5: deferred to 0.5.1 by user decision 2026-10-14 | open, deferred to 0.5.1 |
| MD-2 | M8: a `PreToolUse` nudge on Bash, narrow. Spike first, to measure whether it saves time or tokens at all. Built only if the spike shows a saving. | 0.5.0 TRACKER, row M8: deferred 2026-10-15 | open, deferred to 0.5.1 |
| MD-3 | D257: a heading whose text starts with `#` cannot be fetched by that text (`findHeading`). | LEDGER.md, by ID; 0.5.0 TRACKER R4 row | **fixed 2026-10-15** |
| MD-4 | D255: the D237 ambiguity hint can name the request that was just ambiguous, or one that the tool cannot resolve. | LEDGER.md, by ID; 0.5.0 TRACKER R4 row | **fixed 2026-10-15** |

## 3. Serve, writer lease and worktrees

| # | Item | Confirmed present in | Status |
|---|---|---|---|
| S-1 | D260 remainder: after exit 0, a `--no-watch` server that lost the lease leaves `writer.json` (naming the pid) and `writer.lock` behind. The lost holder no longer owns them and does not remove them. | LEDGER.md, D260, Fix cell "Still left behind after exit 0" | **fixed 2026-10-15, in part.** The record is removed when the lease is lost while it still names the holder; the lock directory is left deliberately, because removing it can delete a successor's lock. Reproducing the remainder found a worse defect in the same release path: D274 and D275 (both fixed), and D276 (**OPEN** — the dependency's exit hook removes a lock path it no longer owns) |
| S-2 | ADR 021, "Not decided": a writer running old code (the pid 31197 case) keeps the lease. A guard that makes such a writer stand down is a follow-up. | ADR 021, "Not decided here"; the pid case also in `adr/proposals/graph-reference/spikes/RESULTS.md` | **answered 2026-10-15** — answered, not built. The guard cannot reach the writers it names: it is code, and they are builds that predate it (D277). ADR 021's bullet now says so and why a version axis to drive it was rejected; the achievable half — which build wrote the index (`index_mast_version`) and which the holder runs (`writer.runs_this_version`) — is built |
| S-3 | ADR 021, "Not decided": worktrees get their own state directory and so their own lease. That they run without a watcher is "a separate change". | ADR 021, "Not decided here". **See §4, item A-2**: M7 built the no-watch worktree in `e592ea1` | **answered 2026-10-15** — not a work item. ADR 022 decided both halves (decision 3, the state directory and its lease; decision 2, no watcher even under `--watch`) and `e592ea1` built them, so there was nothing beyond the watcher half for the ADR author to mean. ADR 021's bullet now points at ADR 022 instead of reading as open (D278) |
| S-4 | M7, open: a subagent that Claude Code puts in a worktree uses its parent's server, which points at the main checkout (inferred from how MCP servers are configured, not measured). | 0.5.0 TRACKER, row M7; ADR 022, "Not decided here" | open |
| S-5 | M7, open: seeding a worktree's index by cloning the main checkout's needs a content-hash skip first. Measured on nest: 8.4 s against 6.5 s for a full index. "Deferred to 0.5.1 at the earliest." | ADR 022, "Not decided here"; 0.5.0 TRACKER, row M7 | open, deferred to 0.5.1 at the earliest |
| S-6 | ADR 022, "Not decided": a state directory given as an absolute path, or one outside the worktree, makes the worktree's server index into another checkout's index. Not guarded. | ADR 022, "Not decided here" | **fixed 2026-10-15** (D279, **S0**). It was worse than the bullet says: all four routes reached it (`--state-dir`, `MAST_STATE_DIR`, a committed `mast.config.json`, and the worktree's `mast serve`), none warned, and the main checkout was left answering `[]` over a file that was on disk. `runIndex` now refuses the write and `checkAndRefreshIfStale` skips its own, so the server still serves reads; the error names the layer that supplied the path. ADR 022 amended with the decision and its two named limits |
| S-7 | D158 remainder: one open file per indexed file, so several servers on a large repository can fill the descriptor table again. Nothing counts or reports what a watch holds. One recursive watch is in reserve behind a spike. | LEDGER.md, D158, Fix cell "Fixed in part … Still open" | **fixed in part 2026-10-17.** "Nothing counts or reports what a watch holds" is answered: `mast_status` reports `watched_paths`, null rather than zero when the server answering holds no watch. Measured: nest 1,965 paths, n8n 17,182, with the OS watch count agreeing on nest. **Still open, and now sized**: one path per watch is unchanged, so several servers on a large repository can still fill the table — measured live while doing this, seven `mast serve` processes with the machine's table at 75,736 of 122,880. The recursive watch remains the reserve option, and a watch of n8n took 9.2 minutes to settle with 5,575 of its 7,155 directories unlistable, cause not established |

## 4. Scorecard and eval-suite

| # | Item | Confirmed present in | Status |
|---|---|---|---|
| SC-1 | D248 remainder: a wrong middle hop. The `(1,3)` mutation (`src/index.ts:helper` goes straight to `lib.ts:helper`) is not a cycle, and a line item keyed on the end cannot see it. The scorer before D225 did not see it either. | LEDGER.md, D248, Fix cell. The 0.5.0 TRACKER R4 row says "D248 (the cycle part)" is fixed | **fixed 2026-10-15** — a new line item, `edge: RE_EXPORTS (one edge per marker)` |
| SC-2 | D228: `replay-check` compares two dumps as sets, so an incremental run that leaves a row twice passes. | LEDGER.md, D228, Fix cell; TRACKER R4 row | **fixed 2026-10-15** — compared as multisets |
| SC-3 | D229: `dumpGraph` reads a subset of the tables the tools read, while `replay-check` says it sees every stored row. | LEDGER.md, D229, Fix cell "OPEN"; TRACKER R4 row | **fixed 2026-10-15** — the dump reads 16 tables and each line carries every column; `DUMPED_TABLES` and `TABLES_WITHOUT_LINES` name what is read and what is not, and the verdict fails over a schema table in neither. Still open, second arm: the unit fixture's `dumpGraph`/`dumpStoredRows` pair lists neither `module_augmentations` nor the two FTS tables |
| SC-4 | D230: the Markdown check's reference reading shares its heading rule with the chunker it checks, so the check cannot disagree with it on that rule. | LEDGER.md, D230; TRACKER R4 row | **fixed 2026-10-15, in part, by user decision**: both readings now read CommonMark's ATX rule, the reference implemented independently of the chunker, and the chunker brought to it (three of the four departures fixed; the indent was the only one that occurs — 26 lines in 16 files of 5,505). `MAST_SPEC.md` §10.1 now states the rule. A `#` line inside an HTML comment is still a heading in the chunker, and the check now reports it rather than sharing it: the strict reading models CommonMark's HTML block type 2, so the departure shows as information instead of silence. No baseline rebuild follows from this: the scorecard scores TypeScript only, so markdown chunks do not enter `eval-suite/baselines/` |
| SC-5 | D231: `eval-suite/GRAPH-SCORECARD.md` says a key with more than one row is `unjudged`. The edges are judged, under `key@line`. | LEDGER.md, D231, Fix cell "OPEN"; TRACKER R4 row | **fixed 2026-10-15** — three places corrected, and `eval-suite/__tests__/graph-scorecard-baseline.test.mjs` now asserts the property against the committed shapes card |
| SC-6 | D232: two eval-suite checks are green over an empty set. `markdown-boundaries.mjs` on a directory with no `.md` prints `0 md files, 0 differ`. | LEDGER.md, D232, Fix cell; TRACKER R4 row | **fixed 2026-10-15** — both halves |
| SC-7 | D203 residual: over the same `corpus_hash` and `scored_typescript_files` (1,281), one card had `program_source_files` 1,337 and reference 4,400, where three others had 1,451 and 4,403. The card does not show it. | LEDGER.md, D203, Fix cell "OPEN". **See §4, item A-1**: TRACKER row D203 says `done` | open |

## 5. Docs, config and unpinned fixes

| # | Item | Confirmed present in | Status |
|---|---|---|---|
| DC-1 | D071 (fixed in part, ADR 018): a dot directory that nobody named is still invisible, and no tool response signals it. "OPEN by decision." | LEDGER.md, D071 | open |
| DC-2 | D068 (fixed for this repository, not in the product): mast still ignores `.gitignore`, so any project with a large ignored directory of source files has the same exposure. A design decision, not made. | LEDGER.md, D068 | **decided 2026-12-22 by the user, built 2026-12-23** as `respect_gitignore`: honouring `.gitignore` becomes a supported option, off by default, so what is indexed today does not change. Goes with `adr/proposals/lazy-worktree-freshness/` |

**Fixed, with no test that pins the fix** (listed separately, as the brief asks. Each row's Fix cell says
so. These are residual gaps, not open defects):

| ID | What is unpinned (quoted from its Fix cell) | Ledger line | Status |
|---|---|---|---|
| D039 | "The CLI print line is unpinned" | 264 | open (no test) |
| D046 | "nothing tests README prose" | 257 | open (no test) |
| D047 | residual "unpinned and named" | 256 | open (no test) |
| D050 | "Unpinned, and the gap is named" | 253 | open (no test) |
| D057 | "Unpinned — a documented figure remains unchecked" | 246 | open (no test) |
| D059 | "Unpinned prose" | 244 | open (no test) |
| D099 | "nothing checks a section reference inside the spec" | 204 | open (no test) |
| D136 | "nothing reads a spec sentence against the behaviour" | 167 | open (no test) |
| D147 | "Unpinned by a test of its own" | 156 | open (no test) |
| D160 | "nothing compares the watcher's rule with" | 143 | open (no test) |
| D161 | "the time itself, since no test watches a …" | 142 | open (no test) |
| D181 | `.mjs` and `.cjs` not covered (see R-8) | 122 | open (no test) |
| D196 | star lookups: "fixed, unpinned" (three parameters, no test with that many files) | 107 | open (no test) |
| D199 | "no test times it" (found by whole-line grep) | 104 | open (no test) |
| D202 | "nothing tests a test's limit" (found by whole-line grep) | 101 | open (no test) |
| D220 | "a comment has no test" | 83 | open (no test) |
| D235 | "The older-index wording is unpinned" (the newer-index branch is pinned) | 68 | open (no test) |
| D238 | "nothing compares README's config table …" | 65 | open (no test) |
| D239 | text-only fix, "Unpinned" | 64 | open (no test) |
| D261 | documentation, "Unpinned: documentation" | 42 | open (no test) |
| D262 | documentation, "Unpinned: documentation" | 41 | open (no test) |

## 6. Known items, checked

Every item the brief named is recorded, at the locations shown:

| Item | Where it is recorded |
|---|---|
| D228–D232 | LEDGER.md, D228–D232 (five rows, all fixed 2026-10-15 — §4); 0.5.0 TRACKER R4 row: deferred to 0.5.1 |
| D253, D254, D255, D257 | LEDGER.md, by ID; the 0.5.0 TRACKER R4 row deferred them to 0.5.1 by user decision. All four were **fixed 2026-10-15** (see R-9, R-10, MD-3, MD-4); the markdown pair's pins are in `src/ast/__tests__/markdown-outline.test.ts` and `src/mcp/tools/__tests__/doc-read-tools.test.ts` |
| D268 | LEDGER.md, by ID. Found 2026-10-15, after this list was assembled — so it appears here and at R-31, not in §6 of the sweep above. See R-31 |
| D248 remainder (a wrong intermediate re-export hop) | LEDGER.md, D248, Fix cell "Still open": the `(1,3)` mutation. See SC-1 |
| D260 remainder (`writer.json` and `writer.lock` after a lost lease) | LEDGER.md, D260, Fix cell. See S-1. Reproducing it found D274 (the same release removing a successor's lock and record — fixed), D275 (`structure.lock` released a lock it had lost — fixed by a pid in the marker) and D276 (the dependency's exit hook removes a lock path it no longer owns — **OPEN**) |
| L7 callback parameters | 0.5.0 TRACKER, row L7. See R-17 |
| L8 unions | 0.5.0 TRACKER, row L8. See R-18 |
| L9 G23 "declared" | 0.5.0 TRACKER, row L9. See R-19 |
| ADR 021 "Not decided here" | ADR 021, "Not decided here". See S-2 and S-3 |

## 7. Conflicts and ambiguities

- **A-1. Tracker says `done`, ledger says `OPEN`.** The 0.5.0 TRACKER lists D178, D185, D186, D187, D188,
  D192 and D203 under "TypeScript — open ledger rows" as `done`. The ledger Fix cells for each say
  `OPEN` or name a residual: LEDGER.md, D178, D185, D186, D187, D188, D192, D203. I treated the ledger
  as authoritative and listed each residual above (R-1 to R-7).
  The 0.5.0 tracker was not changed, and that is for the user to decide.
- **A-2. ADR 021 "Not decided" item on worktrees may be already answered.** It says the worktree
  runs "without a watcher" is "a separate change". M7 built exactly that in `e592ea1` (ADR 022). I
  did not check whether the ADR author meant something beyond it. S-3 is listed as ambiguous, not open.
  **Checked 2026-10-15 (D278): answered, and there was nothing beyond it.** ADR 022 decided the
  state directory and its lease as well (decision 3), so both halves of the bullet were closed when
  it was read as open; S-3 is resolved and ADR 021's bullet is a pointer now.
- **A-3. Leftover pairs with no release decision.** L1, L2 and L3 record what is left (17, 362 and 408),
  but no decision in the tracker says whether they go to 0.5.1. I did not assign them.
- **A-4. The s68 plan's ranks are not reconciled with the tracker.** The tracker's L7–L9 rows summarise
  the plan; R-20 to R-29 are the items it drops or merges. I did not verify the pair counts, which
  the spike marks as upper bounds with inferred risk.
- **A-5. Stale statement in a proposal.** `adr/proposals/resolver-shapes/PROPOSAL.md` says "Schema
  1.4.0 is not released". It was released in 0.5.0. Not an item for 0.5.1; left as a dated proposal.

## 8. Not checked

- Whether any row in the ledger that I marked `Fixed` is wrong. This file lists only what the rows say
  is open, partial or unpinned.
- The 0.5.0 tracker's own statements, beyond the rows cited (for example the R1 accepted pairs).
- `FINDINGS.md` §1 and §3, which the repo's CLAUDE.md says to read before any pre-registration. This
  file is not a pre-registration, and I did not read them.

## 9. Release checks

The 0.5.0 tracker's R1–R5 table is the shape, and these are the same five checks at 0.6.0. All of
them run against the branch as it stands, before the version bump.

| # | Check | Result |
|---|---|---|
| R1 | Regression scorecards at the release commit: each corpus compared against its committed baseline before that baseline is regenerated. The bar is no agreeing pair lost and nothing newly wrong. | done 2026-10-17 at `224dede`, in this checkout. `mast` and `shapes` were re-indexed with the 0.6.0 build and compared against their 0.5.0 cards before being replaced: both PASS, and `mast`'s delta was exactly three added files (`src/indexer/parcel-watcher.ts`, `src/store/paths.ts`, `src/__tests__/comment-citations.ts`) with nothing removed. `n8n-core` and `n8n-cli` were regenerated too, after `v0.5.0` was built in a worktree and made to index the same `n8n-ref` corpus. `compare` had refused the new cards because the reference program held 9,475 files against 9,480 (`cli`) and 3,006 against 3,048 (`core`) over a byte-identical corpus (`corpus_hash` equal), and the run surfaced **14 `POTENTIAL_CALL` keys in `packages/cli` that left `agree`** — 13 now stored at a target the compiler puts elsewhere (`wrong`) and one no longer scored (`unjudged`) — agree 23,141 → 23,127, wrong 0 → 13, unjudged 0 → 1, `lacks` held at 1,069, all test-support callers into `packages/nodes-base` and `packages/testing`. The same run moved 14 `import: the file it resolves to` keys from `agree` to `unjudged` (agree 10,257 → 10,243). The experiment attributed them: both builds produced the same program (`program_files_hash` `d289ad40…`) and the same card — 23,127 agree, 13 wrong on each side — and `compare` between them passes with nothing lost and nothing newly wrong. The moves are the reference's, not the resolver's; the 0.5.0 cards are not comparable to any run on this machine, the v0.5.0 build included. Both n8n baselines were then regenerated from the release build's index, `n8n-cli`'s card carrying those 13 `wrong` keys by name. The corpus recipe and the experiment are recorded in `eval-suite/GRAPH-SCORECARD.md` Re-run 2026-10-18 at `8b7b7bf` after the R4 fixes: all four PASS against the same baselines. `shapes` and both n8n cards changed no key; `mast` changed only keys the fixes added (new symbols with their edges and imports) and removed (`nearestOnly`, replaced by `shadowedExporters`). Nothing that agreed was lost and nothing is newly wrong, so no baseline was regenerated. Regenerated 2026-10-18 at `0e73344`: all four cards replaced. `shapes` PASS. `mast` failed on exactly one key — a newly unjudged `POTENTIAL_CALL` from the `checker-widening` spike fixture `s14-namespace-members` (`a > Kit.make`), a correct edge the reference cannot judge — with nothing lost and nothing newly wrong. The two n8n cards are the first made after D310: `compare` refuses them against their predecessors for the documented spelling change and the new `packages/cli` `program_files_hash` (`0d71f7cd…`) is the `--root .` hash D310 recorded against the old card's `d289ad40…`. `corpus_hash` is unchanged (`8eb64b26…`). `packages/core` is identical on all 18 line items. `packages/cli` moves two: `POTENTIAL_CALL` 23,127/13/1,069/1 agrees, wrong, lacks, unjudged to 23,252/0/958/0, and imports 10,243 agree and 15 unjudged to 10,257 and 1. Of the 125 newly agreeing calls, 111 are the resolver's (98 R-20, 12 R-27, 1 R-21, each measured in its commit); the other 14 are calls into `packages/nodes-base` that the old spelling scored as 13 `wrong` and 1 `unjudged`, and they agree now that the compiler names those files the way mast stores them. That row's immediate conclusion — the moves were not the resolver's — still holds; what does not is the step after it, which treated the 13 as a stable property of the reference and wrote them into the baseline. They were the instrument's damage, and D310 removes them. The 14 import keys that row recorded moving to `unjudged` are back to `agree`. The corpus was re-indexed with the release build: 13,985 files in 160.8 s. |
| R2 | `replay-check.mjs`: an incremental run over real commits still equals a full index, and the imported names the resolver cannot find are counted so a gap shows as a number. | done 2026-10-17 at `224dede`, 100 commits each, PASS on both. This repository (`f6644398` → `224dede`): 11,387 rows after the replay against 11,387 in a full index, 0 missing, 0 extra, 16 tables dumped. nest (`e2ad4e23` → `c3bc75c9`): 34,462 against 34,462, 0 missing, 0 extra. Second part, imported names unresolved on the final tree: this repository 1 of 531 records (`POTENTIAL_CALL` at `src/graph/populate.ts` for `sql`), nest 147 of 1,780 — almost all NestJS decorator names (`Get`, `Post`, `Req`, `Webhook`) imported from `@nestjs/common` in `integration/` and `sample/`, plus one `EXTENDS` for `ConfigurableModuleClass`. No committed predecessor carries these counts, so movement since 0.5.0 cannot be measured; from here it can be. Outputs: `eval-suite/out/replay-mast-0.6.0.json`, `eval-suite/out/replay-nest-0.6.0.json` Re-run 2026-10-18 at `8b7b7bf`, the same 100 commits each, both PASS: this repository `981be19b` to `8b7b7bf`, 11,407 rows after the replay against 11,407 in a full index, 98 runs wrote a file, 532 imported-name records of which 1 is not found (`POTENTIAL_CALL` for `sql`); nest `e2ad4e23` to `c3bc75c9`, 34,462 against 34,462, 22 runs wrote a file, 148 names not found of 2,094 records (147 of the 1,780 import calls and 1 of the 314 structural), the list identical to the 2026-10-17 run's. Re-run 2026-10-18 at the release commit `e8bf533`, the same 100 commits each, both PASS and the tree clean: this repository `6664a9e6` to `e8bf533`, 11,464 rows after the replay against 11,464 in a full index, 0 missing, 0 extra, 98 runs wrote a file, 16 tables dumped, 532 imported-name records of which 1 is not found (`POTENTIAL_CALL` for `sql`); nest `e2ad4e23` to `c3bc75c9`, 34,464 against 34,464, 0 missing, 0 extra, 22 runs wrote a file, 148 names not found of 2,094 records (147 of the 1,780 import calls and 1 of the 314 structural), the same list as both earlier runs. Outputs rewritten in place: `eval-suite/out/replay-mast-0.6.0.json`, `eval-suite/out/replay-nest-0.6.0.json`. |
| R3 | `markdown-boundaries.mjs` on the six roots: still 0 differing files. | done 2026-10-17 at `224dede`, exit 0: **0 differing files on every root.** Measured today — vscode 342, n8n 583, nest 44, directus 96, this repository 1,902, `grizzly-exp/arch` 1,646 — with the n8n root being the prepared `9d9e9bf9` archive at `/tmp/r1/n8n-ref`, since 583 is what the 0.5.0 row's count matches, and the working tree (now `cea974e`, 2,812 commits on) holds 752 and was checked too, also 0. `--strict` reports 2 files, both `grizzly-exp/arch`, both the documented unclosed-fence departure: `proposals/01-libs-leases/PROPOSAL.md` opens four `ts` fences and closes none, and `proposals/24-api-key-limits/IMPLEMENTATION_PLAN.md` has a stray opener before its last heading, so strict CommonMark reads 11 and 1 of their headings as code while the chunker's deliberate rule keeps them. Neither line is indented, so 0.6.0's heading-regex change did not produce them. Two of the 0.5.0 row's counts do not reproduce and it does not name its roots: 1,614 for `grizzly-exp/arch` matches neither 2026-10-15 (1,526 tracked) nor today (1,646); the root the row meant by "grizzly arch" is pinned only by `census.mjs` in the s55 spike. Outputs: `eval-suite/out/markdown-boundaries-0.6.0.json` (six roots) and `…-prepared.json` (the pinned n8n corpus). Running the check also produced D288 and D289, both prose defects in the instruments' own documents Re-run 2026-10-18 at `8b7b7bf`: exit 0, 0 differing files on all six roots (vscode 342, n8n 752, nest 44, directus 96, this repository 1,902, `grizzly-exp/arch` 1,646), the same two `--strict` files and no others. Re-run again 2026-10-18 at the release commit `e8bf533`, after the CHANGELOG, ledger and scorer-document edits: exit 0, the same 0 differing files and the same six counts (342, 752, 44, 96, 1,902, 1,646). |
| R4 | Adversarial review of `v0.5.0..release/0.6.0`, briefed from `docs/defects/SHAPES.md`, with every finding reproduced before it is filed. | done 2026-10-17 and 2026-10-18: three adversarial passes briefed from `docs/defects/SHAPES.md`, every finding reproduced before it was filed and fixed in the commits before the bump. The findings and the defects they exposed are D290-D308 in the ledger. This row's own release record was one of them (D303) |
| R5 | `pnpm gate` at the release commit, and the CHANGELOG audited line by line against the ledger. | done 2026-10-18 at the release commit `e8bf533`: **`pnpm gate` exit 0, 199 files / 3,322 tests.** The CHANGELOG was audited against every ledger row dated 2026-10-15 or later — 68 rows, enumerated from the ledger rather than from memory. Thirty change what a user of the CLI or the MCP tools sees, and each is in the 0.6.0 section (D254–D260, D263–D266, D268, D269, D274, D275, D277, D279, D282, D290–D293, D295–D297, D308, D309, D311–D313); the other 38 are documentation, test, instrument or ledger defects, and D276 is OPEN, so none of them is a shipped change. The audit found one row missing — D313, the R-21 cast fix, which had landed without one — and filed it with its reproduction against the pre-fix extractor. It also corrected the 2026-10-17 R1 attribution: the 13 `wrong` edges that row recorded as a property of the reference agree once D310 spells the paths once. Two earlier gate runs on the same source failed only watcher event-delivery tests while the machine carried a load average of 32 from unrelated processes; each passes alone in under two seconds, and the third full run was green. |
