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
| M2 | Doc chunks share `mast_search` results with code. s01: a named declaration is never displaced (0 of 1,191), but a bare lowercase word on a docs-heavy repo is (2 of 47, post hoc), and 60.5% of the top 10 of 12 real agent queries were docs. Action: say in the tool description how to keep docs out (`language`) or ask for them. A pre-registered stage 2 is not run for 0.5.0. | doc-search-quality `RESEARCH.md`, s01 `findings.txt` | open |
| M3 | eval-suite's markdown check counts 1,894 `.md` files in this repo; the index holds 120. Find why, and whether the check or the walker is wrong. | this file | open |

## TypeScript — open ledger rows

| # | Item | Status |
|---|---|---|
| D178 | A value the file declares is read as the type-only import of the same name (S1). | open |
| D185 | `(await x).run()` on a type with a `then` read as that type, no chain (S1). | open |
| D186 | A method a module augmentation adds to a class is not seen (S1). | open |
| D187 | `Omit<A,'k'> & { k: B }` read as `A` for `k`, parameter and field (S1). | open |
| D188 | A JSDoc `@type` cast inside a chain in a `.js` file is ignored (S1). | open |
| D192 | An overload a module augmentation adds to a function is not seen (S1). | open |
| D203 | A scorecard run can build a smaller reference without saying so (S2). | open |
| D210 | `descriptors.SyncDescriptor0<T>` in a signature is not read; needs the named type's own file ("stage 9b") (S3). | open |

## TypeScript — lacking edges on vscode (25,330 after D218)

Group sizes are from s52 (before D218, which moved 196). "Probe" means a small project reproduces
the cause.

| # | Group | Pairs | Recorded in | Status |
|---|---|---|---|---|
| L1 | A field set from a function call (G05) | 891, probe | s52 | open |
| L2 | `ns.T` annotations and `extends ns.X` | 808, probe | s52 | open |
| L3 | A class declared inside a function | 1,636, probe | s52 | open |
| L4 | An object type literal | 515, probe | s52 | open |
| L5 | A top-level constant's initializer (G06). MAST_SPEC says it is deliberately not read; changing that is a decision, not a fix. | 836, probe | s52; MAST_SPEC ~2942 | open |
| L6 | D218's remaining 20: a chain step whose return type is not stored | 20, inferred | s54 | open |
| L7 | Callback parameters | 3,627, no probe | s52 | open |
| L8 | Unions | 2,516, no probe | s52 | open |
| L9 | G23 "declared", cause unknown | 1,265 | s53 | open |

L7–L9 need type inference or a diagnosis first. They are worked last, and the release does not
wait on them: each ends either fixed or `deferred` with what was learned.
