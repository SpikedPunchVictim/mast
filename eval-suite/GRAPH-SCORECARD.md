# Graph scorecard

`graph-scorecard.mjs` scores every kind of thing mast stores about TypeScript against the
TypeScript compiler, one line item per kind. It is run after each change to the graph, and
`compare` shows what the change did to every line item, key by key.

The reference is the compiler API. The script imports no mast code and does not use
`mast index --checker`, which resolves through mast's own symbol and import rows.

## Use

```
# 1. Build the change, then index the corpus with it, into a state directory of its own.
pnpm build
MAST_STATE_DIR=<state> node dist/cli/index.js index          # run from the corpus root

# 2. Score that index.
node eval-suite/graph-scorecard.mjs run --root <corpus> --tsconfig <tsconfig.json> \
     --db <state>/graph.db [--prefix <dir/>] [--workspace-src] --label "<build and corpus>" \
     --out eval-suite/out/<name>.json

# 3. Compare with the committed baseline. Exit 1 if anything that agreed was lost, or
#    anything is newly wrong, unjudged or extra, or the two are not of the same corpus.
node eval-suite/graph-scorecard.mjs compare eval-suite/baselines/<name>.json eval-suite/out/<name>.json
```

When a change is accepted, its scorecard replaces the baseline in the same commit, so the
baseline is always the graph of the commit it sits in.

`--root` is resolved to its real path before any file is named, so two spellings of one
directory (`/tmp/x` and `/private/tmp/x`) produce the same card and compare (D310). A card
made before 2026-10-18 with a root written through a symlink names some files by their
absolute paths and is not comparable to runs from the fixed scorecard.

The baselines are plain JSON with one key per line, not compressed, so that git stores each
new version as a difference from the last. A compressed file shares nothing with the one
before it. The cost is in the checkout, where `n8n-cli.json` is 20 MB. `run` and `compare` still read and write `.json.gz` when a path ends
that way.

| Baseline | Corpus | `run` arguments |
|---|---|---|
| `baselines/mast.json` | this repository | `--root . --tsconfig tsconfig.json` |
| `baselines/n8n-core.json` | n8n `9d9e9bf9`, materialised with `git -C <n8n> archive 9d9e9bf9 \| tar -x -C <dir>` and prepared with `pnpm install --ignore-scripts --frozen-lockfile` — the workspace links are what let its tsconfigs resolve — every package indexed, `packages/core` scored, and the directory named `n8n-ref` because `compare` matches on `root` | `--tsconfig packages/core/tsconfig.json --prefix packages/core/ --workspace-src` |
| `baselines/n8n-cli.json` | the same index, `packages/cli` scored | `--tsconfig packages/cli/tsconfig.json --prefix packages/cli/ --workspace-src` |
| `baselines/shapes.json` | `fixtures/resolver-shapes/`, indexed from that directory | `--root eval-suite/fixtures/resolver-shapes --tsconfig tsconfig.json --workspace-src` |

**Regenerated 2026-12-23 for the top-level callers (R-15): `shapes` and `mast`.** A file's top-level
code is a caller now, stored as a row named `<top level>`, and its calls are judged with that name
where they were judged with none. `shapes` passes `compare`: 14 more agreeing `POTENTIAL_CALL` pairs, none
wrong. `mast` passes too, with 186 more agreeing and none wrong or lost; its card dated from before the
1.0.0 work, so that count holds the growth of this repository as well. The two n8n cards are not
regenerated. The same build was scored whole on vscode and on n8n `cli` against the build before it:
13,022 and 382 more agreeing, 9 and 0 wrong, and no other caller's pairs changed. The nine are receivers
narrowed by a type test (`checker-widening/spikes/s70-one-row-per-file/RESULTS.md`).

**Regenerated 2026-10-19 for O's named and compound parameter types (D320): `shapes` and `mast`.**
Both were compared against the cards they replace and passed: nothing that agreed was lost and
nothing was newly wrong. `shapes` gains 12 agreeing `POTENTIAL_CALL` pairs — the six shapes the
`object-literal-argument` package gained (a same-file interface, alias and intersection; a named,
inline and intersection parameter declared in `remote.ts`), each with its outer call edge — plus the
new file, imports and symbols. `mast` gains 17 agreeing, the new code's own calls. The two n8n cards
were re-run: `compare` refuses them for the corpus-program reason D319 recorded (3006 → 3048 and
9475 → 9480 files), and their `POTENTIAL_CALL` judgments are identical in every bucket regardless
(agree 1,151 / 23,296, lacks 53 / 914, wrong 0 / 0), so no pass is claimed for them.

**Vscode re-indexed 2026-10-19 for the union at the end of a chain (L8-F2, D322).** Against the
card from before this change, `compare` **passes**: `POTENTIAL_CALL` agree **+806**, wrong 0, lost 0,
no unjudged or extra. The first measurement of the same rule stored 12 wrong edges — `lastFocusedList`
unions of UI classes narrowed by `instanceof` — and the narrowing refusal now covers a chain's root;
that removed the 12 and 164 pairs that had agreed. Against the `s64` card the whole batch
is +4,159 agreeing with the same six declaration-site mismatches the earlier re-index recorded, so
this change adds none. n8n moved no judged pair; its cards remain not comparable.

**Vscode re-indexed 2026-10-19, after D314–D320 and D321.** The corpus was indexed (10,180 files,
+182,876 chunks, the same counts as s64) and scored against the s64 card; the two cards'
`corpus_hash` and `program_files_hash` are identical. `compare` refuses the card because the older
scorecard does not record the files it scored, and it reports six newly stored edges the reference
does not name — all declaration-site mismatches: five under a `hasModel(): this is
IActiveCodeEditor` (or `IActiveNotebookEditor`) narrowing, one `marked.js` against `marked.d.ts`.
Against the batch: `POTENTIAL_CALL` agree **+3,353**, lacks −3,353, wrong +6, no extra or unjudged;
`EXTENDS` +24 and `IMPLEMENTS` +37, all `lacks -> agree`. 1,253 of s68's 3,620 L7 pairs now agree.
D321 fixed the 7 `agree -> lacks` pairs the first run found; the final run has none.

**Regenerated 2026-10-18 for the cross-file `Event<X>` listener (D319): `shapes` and `mast`.**
The two cards are accepted against the cards they replace and passed: nothing that agreed was lost
and nothing was newly wrong. `shapes` gains 2 agreeing `POTENTIAL_CALL` pairs — the two shapes the
`event-listener` package gained in `remote.ts` — plus the file, imports and symbols that come with
it. `mast` gains 5 agreeing, net of three calls the refactor moved from `recordEventTypes` into
`eventSignaturesOf`. Both corpora changed with the commit, so the compare reports those moves as
moves rather than losses, by its own same-corpus rule.

The two n8n cards were re-run and **are not comparable**: `compare` refuses them because the
compiler's program over the prepared corpus now holds a different file set (3006 → 3048 for
`packages/core`, 9475 → 9480 for `packages/cli`). Their `POTENTIAL_CALL` judgments are identical in
every bucket regardless — agree 1,151 / 23,296, lacks 53 / 914, wrong 0 / 0, extra 0, unjudged 0 —
so no edge moved. The baselines are left as the reference for that corpus rather than replaced by
cards whose program does not match.

**Regenerated 2026-10-18 for the object-literal argument (D318): all four.** `shapes` gains 4
agreeing `POTENTIAL_CALL` pairs, the four shapes of the new `object-literal-argument` package, and
nothing is newly wrong or newly lacking. `mast` gains 7, from the new code's own calls.
`packages/core` and `packages/cli` moved no scored pair. Nothing that agreed was lost on any of the
four.

**Regenerated 2026-10-18 for the `.then` callback (D317): all four.** `shapes` gains 2 agreeing
`POTENTIAL_CALL` pairs, the two promise shapes in the `callback-parameter` package, and nothing is
newly wrong or newly lacking. `mast` gains 10, from the new code's own calls. `packages/core` and
`packages/cli` moved no scored pair, since a corpus that awaits its promises writes few `.then`
callbacks over an annotated `Promise<X>`. Nothing that agreed was lost on any of the four.

**Regenerated 2026-10-18 for the `Event<X>` listener (D316): all four.** `shapes` gains 5
agreeing `POTENTIAL_CALL` pairs, the five positive shapes of the new `event-listener` package, and
nothing is newly wrong or newly lacking. `mast` gains 9, all from the new code's own calls.
`packages/core` and `packages/cli` moved no scored pair: that corpus declares no `Event<X>` member.
Nothing that agreed was lost on any of the four.

**Regenerated 2026-10-18 for the element callback parameters (D315): all four.** Measured against
the cards of the D314 commit. `shapes` gains 6 agreeing `POTENTIAL_CALL` pairs — the four written
array forms, plus a field and a constructor parameter property — and one `lacks` by design
(`Set<Tool>.forEach`, whose first callback parameter is the stored value, which is E's type
argument). `mast` gains 3 agreeing. `packages/core` and `packages/cli` moved no scored pair; the
sweep behind that zero finds element callbacks on call results
(`this.resourceRegistry.getAll().map(…)`) or on arrays of strings, both outside the rule. Nothing
that agreed was lost, and nothing is newly wrong on any of the four.

**Regenerated 2026-10-18 for the callback parameters (D314): all four.** Measured against the
cards of `7f3c207`, `shapes` gains 29 agreeing `POTENTIAL_CALL` pairs and 5 `PARENT_OF`, with 2
`lacks` by design (a generic callee's type parameter and a union annotation); `mast` gains 52,
the calls among the new helpers and their tests; `packages/core` moved no scored pair; and
`packages/cli` gains 42, every one `lacks -> agree`. Nothing that agreed was lost and nothing is
newly wrong on any of the four. The first cross-file version of the change stored 6 wrong edges
on `packages/cli` — a chain from a callback parameter (`em.createQueryBuilder().update(…)`) was
placed as a call on the parameter's own class — which is why a chain from a deferred receiver now
stores no edge, pinned by the chain case of `callback-parameter-edges.test.ts`.

**Regenerated 2026-10-18 at `0e73344` for 0.6.0: all four.** `mast` and `shapes` were compared
against the cards they replace. `shapes` passed: nothing that agreed was lost and nothing was
newly wrong. Its delta is the two shape packages the resolver work added — `this-constant` (three
calls `agree`, one shape that stores no edge by design) and `array-element` (eight `agree`, one
`lacks` by design) — the two pairs R-24 added to `namespace-import` (`viaStatic` and
`throughNamespace`, both `lacks -> agree`), and the symbols and `PARENT_OF` edges that come with
them. `mast` failed on exactly one key and no other: a newly unjudged `POTENTIAL_CALL` from
the `checker-widening` spike fixture `s14-namespace-members` (`a > Kit.make`), a correct edge the
reference cannot judge because the whole fixture lies outside the program it scores. Nothing that
agreed was lost and nothing is newly wrong; the rest of its delta is what the commits since the
last card added — the interface `HeldLock`, the two `LocalTypeEnvironment` methods the element
rule introduced, and the imports and call edges of the new resolver arms and their tests.

The two n8n cards are the first made after D310's fix, and `compare` refuses them against their
predecessors for the documented reason: **the same 9,475-file program, named by two spellings.**
The new `packages/cli` card's `program_files_hash` is `0d71f7cd…`, the hash D310 recorded for
`--root .`; the card it replaces carries `d289ad40…`, the hash recorded for
`--root /tmp/r1/n8n-ref`. `corpus_hash` is unchanged (`8eb64b26…`).

The counts move, and every move is attributable. `packages/core` is identical on all 18 line
items. In `packages/cli` two line items change. `edge: POTENTIAL_CALL` goes from 23,127 `agree`,
13 `wrong`, 1,069 `lacks` and 1 `unjudged` to 23,252, 0, 958 and 0; `import: the file it resolves
to` goes from 10,243 `agree` and 15 `unjudged` to 10,257 and 1. Of the 125 newly agreeing calls,
111 were `lacks` and are the resolver's: 98 from R-20, 12 from R-27 and 1 from R-21, each measured
in its own commit. The other 14 — the 13 `wrong` and the 1 `unjudged` — are calls into
`packages/nodes-base`, and they agree now for the first time because the compiler names those
files the way mast stores them. **The 2026-10-17 experiment's conclusion that the 13 were a
property of the reference is superseded: they were damage the instrument was doing, and D310's
fix removes it.** The same holds for the 14 import keys the 2026-10-17 run recorded moving to
`unjudged`; they are back to `agree`.

**A regeneration on 2026-10-17 replaced all four cards too.** `mast` and `shapes` were compared
against their predecessors first and both passed: nothing that agreed was lost and nothing was
newly wrong. On `mast` the delta was exactly three added files (`src/indexer/parcel-watcher.ts`, `src/store/paths.ts`,
`src/__tests__/comment-citations.ts`), nothing removed. The two n8n cards went through the
experiment described below before they were replaced.

The two n8n baselines were regenerated too, but only after the question the first run raised was
settled, so their cards are the last to be replaced rather than the first.

The prepared corpus is `9d9e9bf9` again, and its `corpus_hash` is **identical** to the 2026-10-15
cards'. What differs is the reference: the compiler program holds 9,475 files against 9,480
(`cli`) and 3,006 against 3,048 (`core`). D203's rule refuses that comparison, and the run
surfaced what the refusal was protecting: **14 `POTENTIAL_CALL` edges in `packages/cli` that
agreed now disagreed** — 13 stored at a target the compiler puts elsewhere, one no longer scored;
`agree` 23,141 to 23,127, `wrong` 0 to 13, `lacks` held at 1,069.

The experiment that settles it is the build at `v0.5.0` over the same corpus, scored with the same
scorecard. It answers cleanly: **the program is the same one — `program_files_hash`
`d289ad40…` on both sides — and so is the result.** The v0.5.0 build scores 23,127 agree and the
same 13 wrong; the 0.6.0 build scores 23,127 and 13. `compare` between the two passes, with
nothing lost and nothing newly wrong. The moves were the reference's, not the resolver's, and the
0.5.0 cards are not comparable to any run on this machine — the same refusal, with the same
numbers, comes back for the v0.5.0 build as for the release build. So both n8n baselines were
regenerated from the release build's index over `n8n-ref`. `n8n-cli`'s card now carries those 13
`wrong` keys by name, which is what the baseline is for: they are a property of this reference,
identical under both builds, and any later run is measured against them rather than being allowed
to re-discover them as new.

`fixtures/resolver-shapes/` is a corpus of shapes the call resolver gets wrong, one
directory under `packages/` for each. The three real corpora had none of them stored as a
wrong edge, which is how they went unseen: a wrong edge is only counted where the corpus
has the shape. Its baseline is therefore not clean, and is not meant to be. It holds the
edges known to be wrong, so that a fix shows as `wrong -> agree` and a new wrong edge
fails. A shape found by review or in use is added here, with the defect's ledger id, in the
commit that files it. The directory is left out of this repository's own index
(`mast.config.json`) and of lint.

| Directory under `packages/` | Ledger row |
|---|---|
| `property-override` | D115 |
| `new-binding` | D116 |
| `dynamic-import-block` | D117 (`user.ts`); D143, a scorecard defect, and D144 (`held.ts`, `arrow.ts`) |
| `static-instance` | D118 |
| `app`, `core`, `ui` | D119 |
| `barrel-private` | D120 |
| `merged-class`, `same-name-rows` | D121 |
| `constructor-callers` | D122 (the stored edges agree; the defect is in `mast_callers`) |
| `local-shadow` | D123 (`use.ts`), D124 (`loc.ts`) |
| `default-beside-star` | D167 |
| `namespace-import` | the calls rule 11 of MAST_SPEC §10.3.1 reads, and the ones it must leave (a local, a parameter or a callback parameter with the namespace's name). R-24 added the chains: `dom.Widget.create()`, `new dom.Widget().build()`, a local made with `new dom.Widget()`, and `dom.holder.tool.run()` |
| `js-beside-dts` | D162, a scorecard defect, fixed: an edge to a `.js` file that has a `.d.ts` beside it was counted as wrong |
| `namespace-export` | none: calls through a namespace another file exports, imported and then exported or in the `export * as` form (rule 12), and a member of a member, which is not read and is in the baseline as `lacks` |
| `tagged-template` | D165, a scorecard defect, fixed: a tagged template, bare, through a namespace import and with a tag a constant holds, was `unjudged` |
| `interface-method` | none: calls on a parameter and a field typed as an interface, on an interface above it, and on a class merged with an interface (MAST_SPEC §10.1, the methods of an interface). A receiver narrowed to an interface that declares the method again has its edge on the declared type's method: that is in the baseline as `wrong`, and was accepted (`adr/proposals/checker-widening/PROPOSAL.md`, "A row for each method of an interface, built") |
| `this-parameter` | D170: a method with a `this` parameter had its calls on `this` stored to the class it is written in. Also the calls the parameter now reaches, from a function and from an arrow in it (MAST_SPEC §10.3.1) |
| `this-parameter` (`sides.ts`) | D171: what the type of a `this` parameter says of the class and its side (an instance in a static, the class in an instance method, another class that holds it), and the forms a review of the first fix found lost or wrong (`Readonly<this>`, `Pick`, `X \| undefined`, an intersection read by its first member). D172: a field declared on both sides of a class |
| `type-name-scope` | D169: a receiver typed with a type parameter, or with a class declared in a function, that has the name of a top-level class |
| `field-binding` | s20: a field set from `new X()` with no annotation, a type written `X \| null`, a constructor parameter marked `readonly` only, a type parameter constrained to a class. A union of two classes that each declare the method has an edge to each, marked as one of two (s38). Two calls there have no edge by design: a field set from a call, `typeof X` |
| `alias-receiver` | D174 (`outsideFirst`: an interface whose first parent has no row; `datedFirst`: the same one row further up, where an edge to `Timed.getTime` would be wrong). Also s22: a receiver typed with a type alias, read through an alias of an alias, a wrapper, an intersection and an interface with two parents, and a value and an alias of one name (`named`), where an edge to `Real.create` would be wrong. A union whose members each declare the member has an edge to each, marked as one of two (s38). Ten pairs there are `lacks` by design: the second declarer of a member two parts of an intersection declare (5), and a member past an object type, a mapped type, `Pick`, a type parameter and a parent with no row (5) |
| `union-receiver` | s24: a receiver declared with a union whose members inherit the method from one declaration, written in the annotation, behind an alias, with `undefined`, and on a field (5 pairs agree). Also s38: members that declare the method each for itself, written in the annotation and behind an alias, have an edge to each, marked as one of two (8 pairs agree). Four pairs there are `lacks` by design: a member that is an object type (1), and three calls after a test of the receiver (`narrowed`, `narrowedOwn`, `narrowedAlias`), where the compiler has the one member's method and an edge to the other would be wrong |
| `new-receiver` | s25: a method called on `new X()` written in its place: imported, inherited, in parentheses, a class of the file. `new ns.Tool().build()`, a class named through a namespace, was `lacks` by design and is read since R-24. `.describe()` after `.build()`, the second link of a chain, is read now: both links are `agree` |
| `member-chain` | s26: a method called through a chain of members, each read by what its declaration says it is: a field of a field, an interface's property, a constructor parameter property, a getter, a field set from `new X()`, a static field, and a chain that starts at a parameter, at `new X()`, behind `?.` and behind `!`; and a call in the chain, read by the return type the method declares: after a call, after an awaited call that returns a promise, after a method that returns `this`, and after a static method. Two pairs there are `lacks` by design: `h.list[0]?.run()`, an element of an array, and `.run()` after `h.inferred()`, a method with no declared return type |
| `local-constant` | s30: a method called on a local `const` with no annotation, read as called on the expression the constant was set from (a call, an awaited call, a field, another constant), and on a name an object pattern takes out of a constant or of an annotated parameter, read as the member of that name. Two pairs there are `lacks` by design: a call on a `let`, and one on a name the pattern gives a default |
| `this-constant` | R-20: `const that = this` used across a function of its own `this` — a nested function, a function expression, an object-literal getter — read as the enclosing class's method (three calls, `agree`). One pair stores no edge by design: a constant declared inside such a function, whose `this` is that function's |
| `array-element` | R-27: a call on an element of an array whose annotation writes the element type (`tools[0]`, `this.tools[0]`, `readonly Tool[]`, `Array<Tool>`, a chain from an element, a constant set from one, and a for-of over a parameter and over a field): eight calls, `agree`. One pair is `lacks` by design: an element of an array held by a local whose annotation is not written |
| `returned-and-exported` | s32: a method called on what a function returns, read by the return type the function declares (`make().run()`, `(await later()).run()`, `holder().tool.run()`, `const t = make(); t.run()`), and a method called on a constant another file exports, read by its annotation or by the `new` it is set to. Two pairs there are `lacks` by design: a function with no return type written, and a constant set from a call |
| `exported-behind-stars` | D189: a constant read through one `export *` and through two (`throughAStar`, `throughTwoStars`, which agree), and three barrels that declare the name themselves in front of their star, as an object, as a constant set to a call and as a function made by a call (`ownObject`, `ownCall`, `ownMaker`), where an edge to what is behind the star would be wrong; they are `lacks`. `alsoAType` is `lacks` by design: a constant that shares its name with a type its file exports, and `theType` is the type of that name read through the star. Three pairs are `lacks` and known: D192 (`augmented`, an overload a module augmentation adds), the open part of D185 (`awaitedThenable`), and `interfaceConstructor`, `lacks` since the fix of D206 because a constant made with `new X()` is typed only by a class. A fix for one shows as `lacks -> agree`. D190 is not here: the card scores a full index, and what an incremental one keeps is the unit tests' to watch. A `using` local (D191) is not here either: the fixture's `ES2022` target has no `Symbol.dispose` |
| `constructed-argument` | s34: a method called on what a generic call returns, where the call is declared to return what the class it is given constructs (`Container.get(Tool).run()`, `const tool = Container.get(Tool); tool.run()`, a class below, an inherited method, an abstract class, a function). Six pairs there are `lacks` by design: the type argument written out, the class held by a local and by a parameter, a second parameter written with `T` (D194's kind), a field with no annotation set from the call, and a function that returns the class itself |
| `carried-type` | s37: a method called on what a generic call returns, where the call is declared to return what the value it is given carries (`get<T>(id: ServiceIdentifier<T>): T` given `const ITool = createDecorator<ITool>(…)`): chained and through a local, a constant under the name of its interface, an inherited method, a function whose type parameter has a constraint, a field as the receiver, and a generic interface with a second parameter. Six pairs there are `lacks` by design: a generic type that is an alias (D195), a constant with an annotation, a cast between the call and the method, the two calls on a callback parameter with no annotation, and the call that makes the constant `ITool`, which the reference attributes to the interface of the same name and mast, with no row for a constant, to nothing |

The n8n copy has to have its workspace packages built, as for the graph-reference spike
(`adr/proposals/graph-reference/spikes/RESULTS.md`). `packages/cli` takes about 15 s and
1.7 GB (measured 2026-10-08: 20.9 s, 1,653 MB peak).

## Buckets

Every key of a line item is in one bucket. A key is a path and a name, so the same thing has
the same key in two runs — with one exception. Where more than one row of a name is stored,
the name alone cannot say which row an edge is on, so an end of an edge is written
`path:name@line`, the line the declaration it is on starts at (D121). Such an edge is judged
like any other; it is the `symbol:` items, which compare names, that cannot judge the name.

| Bucket | Meaning |
|---|---|
| agree | the compiler and mast both have it |
| wrong | mast has it and the compiler puts it somewhere else |
| lacks | the compiler has it and mast does not |
| extra | mast has it and the compiler has nothing there |
| unjudged | mast has it and the compiler cannot say |

`compare` fails on:

- a key that leaves `agree` for another bucket;
- a key that arrives in `wrong`, `unjudged` or `extra`: something mast stores that the
  compiler does not confirm;
- a key gone from both sides (`agree -> absent`) when the two runs scored the same files.
  `meta.corpus_hash` is a hash of every file the tsconfig names under the prefix, so on a
  fixed corpus such as n8n a key cannot leave unless mast lost the file or the symbol it
  was judged by. When the files changed, as this repository's do with every change, the
  move is listed and does not fail;
- two scorecards whose `meta.root`, `tsconfig` or `prefix` differ, or a second scorecard
  that scored no file. `run` itself exits 2 when it scored no file;
- two scorecards with the same `meta.corpus_hash` whose compiler programs differ
  (`meta.program_files_hash`, a hash of the program's source-file list; a card from before
  it was recorded is compared by `program_source_files` alone, and a card with neither is
  not checked). The hash covers the files scored and not the files the compiler pulled
  in, so the reference can change under a fixed corpus (D203). This is a refusal: the
  cards are not comparable, and no move in them is a verdict on the change. A different
  corpus is expected to give a different program and is not refused.

Every other move is listed and does not fail: a `lacks` that becomes `agree` is the gain a
change was made for.

## Line items

What mast stores, which tool reads it, and what the scorecard compares. The "read by" column
is from reading `src/graph/queries.ts` and `src/mcp/tools/`, on 2026-10-07.

| Line item | Stored as | Read by | Compared with |
|---|---|---|---|
| `file: indexed` | `files` | every tool | each TypeScript file the tsconfig names under the prefix. A file mast indexes and the tsconfig does not name is not counted |
| `symbol: function` | `symbols`, kind `function` | `mast_signature`, `mast_project_skeleton`, `mast_callers` | top-level function declarations, and top-level variables initialized with an arrow function |
| `symbol: class` | kind `class` | the same | top-level class declarations |
| `symbol: method` | kind `method`, named `Class.member` or `Interface.member` | the same | methods, constructors, getters and setters of a top-level class, and the methods of a top-level interface (since 2026-10-10). A method an interface shares with a class of its name in the file, or with an earlier declaration of the interface, is counted once |
| `symbol: interface` | kind `interface` | the same, and `mast_implementors` | top-level interface declarations |
| `symbol: type` | kind `type` | the same | top-level type aliases |
| `symbol: export` | kind `export`, a marker | `mast_rename_impact` (barrel rows) | each name in `export { ... } from '...'`, and each named import exported by a clause with no `from` |
| `symbol: one key, more than one row` | two declaration rows of one `path:name` | whichever tool looks the name up | nothing: this item compares names, so every such key is `unjudged` in it. An edge with one at either end is judged all the same, under `path:name@line` (D121). A getter and setter of one property are not counted |
| `symbol flag: is_exported` | `symbols.is_exported` | `mast_project_skeleton` | the `export` modifier, or a later `export { name }`; a member is exported when its class is and it is not private |
| `edge: PARENT_OF` | class or interface to member | `mast_callers` (a class's callers include its constructor's), `mast_implementors` | one per member above |
| `edge: EXTENDS` | class or interface to its parent | no tool directly; the resolver follows it for a call of an inherited member (since 2026-10-08), and repair reads it | each `extends` type the compiler resolves to an indexed declaration |
| `edge: IMPLEMENTS` | class to interface | `mast_implementors` | each `implements` type, the same way |
| `edge: RE_EXPORTS (to the declaration)` | marker to the next marker or the declaration | `mast_rename_impact`, and the resolver's chain walk | the declaration the compiler reaches from the exported name; mast's chain is followed to its end first |
| `edge: RE_EXPORTS (one edge per marker)` | counted, not stored: the `RE_EXPORTS` edges leaving each marker row | `mast_rename_impact` (barrel rows) | one. A marker with more than one such edge is `wrong`: an exported name reaches one declaration, so the extra edge sends a rename to a site that does not carry it |
| `export * (file to file)` | `re_export_files` | the same | the file each `export * from` resolves to |
| `import: the file it resolves to` | `imports.resolved_path` | `mast_dependencies`, `mast_signature` (parameter types), incremental repair | the file the compiler resolves the specifier to, for each `import` and each `export * as ns from` that is not type-only (mast gives the second an import row, to record what `ns` stands for) |
| `import: named binding` | `imports.symbols` | the same | each name in `import { ... }`, under the name the module exports, and each name destructured from `await import('...')` |
| `edge: POTENTIAL_CALL` | caller to callee, one row per pair | `mast_callers`, `mast_rename_impact` | each call or `new` the compiler resolves to an indexed declaration, per caller |

Two breakdowns of `edge: POTENTIAL_CALL` are printed and kept in the file. They are not
part of the verdict, since they hold the same keys:

- by the label mast stored the edge with (`import`, `same_file`, `field_type`,
  `parameter_type`, `new_expression`, `this_method`, `super_method`, `construction`,
  `static_method`, `checker`);
- by how the call is written (`f()`, `ident.m()`, `this.m()`, `this.field.m()`,
  `super.m()`, `new X()`, `expr.m()`), in the caller's file or another. This is where a
  lacking edge is counted, since an edge mast did not store has no label.

`mast_exports` and the `only_exported` filter of search read `chunks`, not `symbols`
(`src/mcp/tools/exports.ts`, `src/search/fused.ts`). Nothing here scores `chunks`.

## How a call edge is judged

- The caller is the nearest enclosing declaration mast has a symbol for.
- `new X()` reaches `X`'s constructor when the class declares one, and the class otherwise
  (decided 2026-10-07).
- When the name called is a variable, a parameter or a field, the target is the declaration
  of the signature the compiler picked. For `new` with a constructor's signature it is the
  class constructed, by the rule above: `const { X } = await import('./x'); new X()` reaches
  `X.constructor` when `X` declares one and `X` otherwise, not the constructor `X` inherits.
  A variable typed `{ new (): T }` keeps the signature, which is no indexed declaration.
- A tagged template is a call of its tag (D165).
- A declaration in a `.d.ts` (`.d.mts`, `.d.cts`) that has an indexed `.js` or `.jsx`
  (`.mjs`, `.cjs`) beside it stands for the declaration of the same name in that script,
  when mast has one: the script holds the code, and it is the file mast resolves the import
  to. The same for the file an import resolves to (D162). A declaration file with no such
  script, or whose script has no symbol of the name, is kept.
- A stored edge the compiler does not have is `wrong` when every call of that name in the
  caller resolved, and `unjudged` when one did not.

## What has no line item

Counted under "Seen by the compiler and given no line item" in each run, and in `notes` in
the file. mast stores no row for these, so there is nothing to compare:

- enums, namespaces and what a `declare module` or `declare global` block holds,
  `export default <expression>`, top-level variables that are not arrow
  functions, top-level destructuring;
- the name a default or namespace import binds, and imports for side effects (the
  statement's file is scored under `import: the file it resolves to`);
- calls outside any declaration in a file the parser could not read whole, which has no
  top-level row, and calls whose callee is not a name or a property (`a[b]()`, `f()()`).

Not scored at all: JavaScript and Markdown files, search ranking, chunk contents, line
numbers, and the parameter types `mast_signature` resolves when asked.

## Limits

- The reference is the compiler's, but three of its inputs are mast's rows: a call target
  counts only when mast has a symbol at that `path:name`, the caller is the nearest
  declaration mast has a symbol for, and outside `--prefix` no symbol is scored. A symbol
  mast loses takes its edges out of both sides. On a fixed corpus that now fails as
  `agree -> absent`; on a corpus that changed it does not.
- A key is a path and a name, so a `symbol:` item cannot tell two rows of one key apart and
  the name is `unjudged` there. An edge can, because its ends carry the declaration's line
  (`path:name@line`), and a stored edge on either row is judged as usual.
- `unjudged` holds a stored edge when any call of that name in the caller has no compiler
  symbol (a receiver typed `any`), and also correct edges from syntax the script does not
  visit: decorators that are not calls.
- No tool's answer is scored. `mast_callers` returning nothing for a class merged with an
  interface, and its transitive walk stopping at a class with a constructor, are both
  `agree` here, since the stored edges are right.
- Only `scorecard-lib.mjs` has tests. Nothing pins what `run` reports for a given graph.

- An import the compiler resolves outside the index is `agree` if mast names the same file
  and `unjudged` otherwise. Only an indexed file can be lacking.
- `--workspace-src` maps a workspace package to its source only when the package is under
  `<root>/packages` (at any depth, D152) and has a `src/` directory. A call into a package
  it does not map resolves to build output, and a right edge into its source is then
  scored as wrong. One import on n8n is unjudged for this reason.
- A named import with an alias is compared under the exported name, which is what
  `imports.symbols` holds. The local name is in `imports.aliases` since schema 1.4.0 and is
  not scored.
- The `checker` label does not appear in the baselines: they are indexes built without
  `--checker`.
- Members of a class that is not at the top level of its file are not symbols on either
  side.
