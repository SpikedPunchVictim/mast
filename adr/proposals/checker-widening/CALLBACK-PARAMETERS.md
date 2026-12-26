# callback-parameters — L7, the parameter whose type the caller says

**Status:** proposed 2026-10-18; the storage decision is made (F1, below, chosen by the user on
2026-10-18). Stage 1 (D) landed in full on 2026-10-18 as D314 — both halves, with F1's `params` key
written and read — stage 2 (A) landed the same day as D315, stage 3 (E) as D316 (the same-file
half, with the cross-file half following as D319 on the same day), stage 4 (P) as D317 and stage 5
(O) as D318. Every stage the proposal lists has landed; the limits each one recorded are in its
ledger row. A follow-up measurement of what the same-file halves read on vscode (E and O: 1 of 492
and 0 of 218; A and P: 408 of 1,455 and 29 of 145) is the last section before Instrumentation;
D319 then landed the cross-file `Event<X>` half that measurement sized at 436 pairs. This file
states the design and the evidence it rests on.

This is tracker R-17 with its named sub-shapes R-22 (L7-E), R-25 (L7-D) and R-26 (L7-A). It
addresses a call such as

```ts
this.tools.forEach((tool) => tool.run());
```

where `tool` has no annotation. Its type is contextual: it is parameter 0 of the function the
arrow is passed to, and that function's signature is in the declaration of `forEach`, not in the
calling file. The resolver stores no edge for `tool.run()`, because it has never stored what a
function declares its parameters to be.

## What is measured, and by whom

All counts below are **s68's** (`spikes/s68-l7-l9-diagnosis/findings.txt`, committed, measured on
vscode 2026-10-14). They are quoted, not re-derived here; they are pair counts and the classes are
name-based heuristics, as that file says of itself.

| Class | Pairs | The type the callback parameter takes | What has to be stored |
|---|---|---|---|
| A (R-26) | 1,455 | element type of the outer receiver (`forEach`, `map`, `filter`, …) | none new: `elementTypeOf` already reads the four written array forms (R-27) |
| E (R-22) | 492 | the type argument of the property's declared `Event<X>` | the type argument, which `DeclaredType` drops today |
| D (R-25) | 439 (+161 M mixed) | the one written function-typed parameter of the outer declaration | parameter-typed signatures, which nothing stores today |
| P | 145 | the value type of a `.then(cb)` receiver | the `Promise<X>` argument, or the receiver's declared type |
| O | 218 | property of a type literal passed as the parameter | the type literal's members |
| G / V | 209 / 348 | a type parameter of the callee, inferred from other arguments | **out of scope** — generic inference |
| N/N2 | 85 (77 of them generic) | `new X(cb)` with a concrete callback parameter | 8 concrete: falls out of D |

Annotated outer receivers are the smaller half of A: 548 of 1,451 located sites, of which 491 are
a plain array form. The rest are a local const with no annotation (303), `a.b` (209), a call
result (179), a `this.field` with no annotation (79, many `new Set<X>()`) and others — those are
the second hop A still does not reach after the first stage.

## Decisions already made that bind this work

Looked for in `adr/`, `MAST_SPEC.md`, `FINDINGS.md`, `docs/defects/` and the s68 journal before
proposing:

1. **Better no edge than a wrong one.** Every stage keeps this: a parameter whose type cannot be
   read gets no binding, and the call stays in `potential_matches`.
2. **Generic inference stays out** (tracker R-17's own scope note, R-29's "not recommended before
   a generics design"). Classes G, V and the generic half of N are therefore not work items here.
3. **`fields` is the place a symbol row carries data about its members** (D115's F2 decision), and
   **a member type is stored as a `TYPED_AS` edge with metadata** (`emitMemberTypes`), not as a
   column on the member.
4. **Schema 1.4.0 shipped in 0.5.0** (D267's correction to the resolver-shapes proposal), so any
   schema change reaches every user through a rebuild. `CURRENT_SCHEMA_VERSION` does not move
   without a user decision — which is why the storage shape is the open question below.
5. **`FINDINGS.md` §1 and §3 were checked.** §1's unread series are the indexing-performance
   journals and two retrieval registers; none names call edges. §3's dead hypotheses are
   performance and retrieval claims; none touches contextual typing. The only prior statement
   about this shape is `checker-widening/PROPOSAL.md`, "Left as it is": *a parameter with no
   annotation that takes the value in a callback … has no stored type*. That was a deferral, not
   a refutation.

## What each stage has to read, and where it would live

**1. Parameter signatures (D, then N's concrete sites).** A declaration's parameters, in order,
with the type each is written (`(tool: Tool, n?: number, ...rest: Tool[]) => …`). Read at the
call site that passes the arrow, matched by argument position.

**2. The call site binds the arrow's parameters.** `localDeclarations` already visits function
expressions and arrows and already binds annotated parameters (`collectParamBindings`); the new
input is the callee's parameter type, which is known only when the call's receiver is resolved.
The binding is per (callee declaration, argument index), and it must respect shadowing exactly as
a written parameter does.

**3. A without new data (R-26).** `elementTypeOf` already answers "what is an element of this
written array type" for parameters, fields and constructor parameter properties (R-27). Where the
outer receiver is one of those, the callback's parameter 0 is that element. `new Set<X>()` and
`Map<K, V>` need their first type argument, which is the same data item as E.

**4. `Event<X>` (R-22).** `DeclaredType` keeps the head name only (`Event`). The type argument is
written in the same annotation and is dropped at `declaredTypeIn`. It is stored on the declaring
class or interface's own symbol row (`symbols.fields`, beside `class_fields` and `params`), not on
the `TYPED_AS` edge: `insertMemberTypes` normalises every `TYPED_AS` record into `member_types`
columns and `insertEdgesReportingUnresolved` skips `TYPED_AS`, so `edges.context` never survives
the write. The `fields` column has no schema version of its own, so this needs no bump and no
rebuild.

**5. `.then` and object-literal arguments (P, O).** P needs the value type of the receiver, which
is `Promise<X>`'s argument where written and the receiver's declared type otherwise. O needs a
parameter whose type is written as a type literal: its members' names and types are the only way
to know what the arrow's property is.

## The decision: where parameter signatures are stored

| # | Shape | Schema | Pros | Cons |
|---|---|---|---|---|
| F1 | a JSON key on `symbols.fields`, beside `class_fields` (`params: [{name, type, optional, rest, literal?}]`) | **none** | written and deleted with the row, like `class_fields`; no migration; no new read path | `fields` is named for class fields and its readers must leave the key alone; two meanings in one column |
| F2 | a new `params TEXT` column on `symbols` | bump 1.4.0 → 1.5.0, one rebuild per user | one column, one meaning; the schema says where it is | a rebuild for data that is derived state anyway; `CURRENT_SCHEMA_VERSION` needs the user's decision |
| F3 | a `symbol_params` table | bump | queryable by parameter type | a join on the resolution path for data only ever read whole; nothing needs the query |

**Decided: F1**, by the user on 2026-10-18. It follows the precedent set for class fields (D115
F2), needs no schema decision, and is deleted with its row. If a later stage needs to query by
parameter type, that is the evidence F3 asks for and does not have yet. `CURRENT_SCHEMA_VERSION`
does not move for this work.

## What landed on 2026-10-18

Stage 1 (D), **both halves**, as D314, pinned by `callback-parameter-edges.test.ts` and the
`callback-parameter` package in `fixtures/resolver-shapes`.

**In the same file.** The extractor has no store: `extractEdges` is given one file's tree and
nothing else. A declaration in that file is read directly (`declarationsOfFile`, once per parse),
`callbackParametersIn` matches each function-valued argument to the parameter at its position, and
`collectCallSites` seeds that function's parameters through `bindCallbackParameters`, by position
and only where the function writes no type of its own.

**In another file.** `paramsOfDeclaration` stores what each declaration writes for its parameters
on its symbol row — a `params` key in `symbols.fields`, F1, beside the class fields already there,
so **no schema change**. A call on a callback parameter is written as an edge record naming the
declaration, the argument position and the parameter position; `resolveCallbackEdges` reads the
row when the edge is written, and resolves the named type in the *declaring* file's scope, since
the type is a name of that file and not of the caller's. A chain from the parameter
(`em.createQueryBuilder().update(…)`) stores no edge: what the first call returns is another
file's to say, and the first version that ignored this stored 6 wrong edges on n8n.

The dependency is incremental for free: the call into the declaration is an edge into that file,
which is how `repairEdgesAfterWrites` finds the reader when the declaration's file is written, and
a declaration the index gains later is a changed name the reader imports. The test
`is placed again when the declaration it reads changes` pins it by comparing an incremental run
with a full index of the edited tree.

Measured against the 0.6.0 cards: `shapes` +29 agreeing `POTENTIAL_CALL`, +5 `PARENT_OF`, 2
`lacks` by design; `mast` +52; `packages/core` unchanged; `packages/cli` +42, all
`lacks -> agree`. Nothing lost, nothing newly wrong on any of the four.

Not read yet, and named in D314's row: a type parameter the callee infers (G/V/N-generic, out of
scope), a union or object-type annotation, a destructured or defaulted callback parameter, and
`Promise.then` (P).

**In an array method's callback (A, R-26), as D315.** `elementCallbackTypes` reads the element type
the receiver's annotation writes — the same four forms `elementTypeOf` reads (R-27) — for a
parameter, a field or a constructor parameter property, and binds the function passed at argument 0
for the methods whose first callback parameter is one element (the `forEach`/`map`/`filter`/`some`/
`every`/`find` family and `sort`). `reduce` is excluded, because its first parameter is the
accumulator and a call may pass an initial value of another type; `Map.forEach` and `Set.forEach`
are excluded because their first parameter is the stored value, which is E's type argument.

The rule runs *before* the resolved callee, and the measurement is why: `xs: Array<T>` binds the
receiver to the head name `Array`, so the call resolves to `Array.map` — a name no file in the
corpus declares — and the declaration the call "reaches" is the library's. The same ordering is
what lets `this.tools.forEach(…)` and `readonly Tool[]` be read, since the first resolves through
the field member and the second resolves at all only by element.

Measured on the four cards: `shapes` +6 agreeing `POTENTIAL_CALL`, one `lacks` by design
(`Set<Tool>.forEach`); `mast` +3 agreeing; n8n `packages/core` and `packages/cli` moved no scored
pair. The n8n sweep explains the zero rather than leaving it unexplained: its element callbacks are
on call results (`this.resourceRegistry.getAll().map((registered) => registered.getResourceUrl())`)
or on arrays of strings, whose element names no class — two of the cases A's own section already
names as the second hop it does not reach.

**The listener of an `Event<X>` member (E, R-22), as D316 — the same-file half.**
`recordEventTypes` reads the type argument off the member's own annotation (a field, an interface
property signature or a constructor parameter property) once per parse, and `callbackParametersIn`
binds the listener's first parameter to it.

The plan above was wrong about where the argument can live, and the correction matters. It said the
type argument can ride on the `TYPED_AS` edge's `member` metadata because `edges.context` is JSON.
It cannot: `insertMemberTypes` normalises every `TYPED_AS` record into `member_types` columns, and
`insertEdgesReportingUnresolved` explicitly skips `TYPED_AS`, so no raw record with the argument
survives the write. A `type_args` column on `member_types` would work, but it is a schema bump; the
cheaper place is `symbols.fields`, which already carries `class_fields` and (since D314) `params`.

Measured: `shapes` +5 agreeing `POTENTIAL_CALL` (the five positive shapes), nothing wrong or newly
lacking; `mast` +9, the new code's own calls; n8n `packages/core` and `packages/cli` moved no scored
pair, because that corpus declares no `Event<X>` member.

**The cross-file half, as D319.** The class or interface chunk now carries its `Event<X>` members
as `SymbolFields.events` (`[{member, type}]`) on the owner's own row — no schema bump, no rebuild;
an index written before it reads as empty until its files are next extracted, as with `params`.
`resolveCallbackEdges` resolves the owner when the callee has no row (a property has none), reads
the listener, and resolves the listener's member in the **declaring** file's scope. The owner row is
kept as a `chain_reads` row, which is what repairs a caller that reaches the declaration through a
barrel: the dependency is the owner, not the callee, so no call edge into the declaring file exists.

Measured: `shapes` +2 agreeing `POTENTIAL_CALL` (the two cross-file shapes), nothing wrong or newly
lacking; `mast` +5 agreeing net of three calls the refactor moved into `eventSignaturesOf`; the two
n8n cards' `POTENTIAL_CALL` judgments are identical in every bucket (agree 1151 and 23296, lacks 53
and 914, wrong 0), though `compare` refuses them because the prepared corpus's program now holds a
different file set (3006→3048 and 9475→9480 files) — recorded rather than counted as a pass.
Not read: a member on a type alias, a getter, an inherited member, a union type argument, and an
aliased `Event`.

**The `.then` callback (P), as D317.** `promiseValueOf` reads the one class a `Promise<X>`
annotation holds (through `promisedBy`, which already refuses a `Promise` the file declares or
imports), and `promiseCallbackTypes` binds the first parameter of the function passed to `.then`.
The rule runs before the resolved callee for the same reason A's does: `p: Promise<Tool>` binds the
receiver to the head name `Promise`, so the call would resolve to `Promise.then`, which no corpus
declares. `catch` and `finally` are not read — their callbacks are not given the carried value.

Measured: `shapes` +2 agreeing `POTENTIAL_CALL`, nothing wrong or newly lacking; `mast` +10, the
new code's own calls; both n8n packages moved no scored pair, since a corpus that awaits its
promises writes few `.then` callbacks over an annotated `Promise<X>`.

**The function in an object-literal argument (O), as D318.** `literalCallbackTypes` reads the
properties of a parameter's *type literal* — name to the parameter types of a function type — and
binds the function written under that key in the argument object literal.

This is the narrowest of the five, and deliberately so. The proposal's scope line says "a
parameter whose type is written as a type literal", and that is what is read: a parameter annotated
with a named type (an `interface`, a type alias) is not read, nor is a declaration in another file,
because a member's property types are stored nowhere. `object-literal-argument`'s four shapes all
agree; the three negative shapes (a property whose parameter names no class, an interface-named
parameter, a value that is a name and not a function) are pinned by
`callback-literal-parameter.test.ts`.

Measured: `shapes` +4 agreeing `POTENTIAL_CALL`, nothing wrong or newly lacking; `mast` +7, the new
code's own calls; both n8n packages moved no scored pair.

**Named and compound parameter types, as D320.** The s68 split measured 162 of O's 218 pairs whose
parameter is not a bare inline type literal: 101 a named type in another file, 49 a same-file
intersection, 6 another file with another written type, 5 another file's intersection, 1 a union.

Same file, no storage. `literalCallbackTypes` reads an `object_type`, an `intersection_type`'s
literal parts, a `union_type` only where every member declares the property with the same callback
types, and a `TypeReference` the calling file itself declares as an interface, a class or an object
type alias. A property two intersection parts declare differently is dropped rather than guessed.

Cross file, no schema bump. An object-shaped parameter stores its function-valued properties on the
declaration's `params` entry (`ParamSignature.properties`, beside the `callback` key D314 wrote), and
an interface or object type alias stores its own function-valued members as
`SymbolFields.properties` on its row. An object-literal argument in another file is deferred once per
function-valued property (`CallbackParameter.property`) and placed from the callee's `properties`; a
named parameter's type is resolved in the declaring file's scope, following its imports, and that
type's row read. The named type's row is kept as a `chain_reads` row, so a change to the type in a
third file repairs the caller. A union of type literals is read only where the property is declared
by every member, for the same reason as the same-file case.

Not read: a nested object literal, an object literal that is not a call argument (a variable
initializer, a return, `new X({...})`), a property written as a method signature, and a parameter
whose named type is itself an alias of another name (the alias stores no `properties`). These are
the 40 non-argument pairs the split measured plus the alias and method-signature cases.

Measured: `shapes` +12 agreeing `POTENTIAL_CALL` (the six new shapes in the `object-literal-argument`
package, each with its outer call edge), nothing wrong or newly lacking; `mast` +17, the new code's
own calls; the two n8n cards' `POTENTIAL_CALL` judgments are identical in every bucket (agree 1,151 /
23,296, lacks 53 / 914, wrong 0), though `compare` refuses them because the prepared corpus's program
holds a different file set — the same refusal D319 recorded, so no pass is claimed there.

## What the same-file halves read on vscode, measured 2026-10-18

The five stages' fixtures prove the mechanisms; they do not say how much of a real corpus each rule
reads. s68's follow-up instrument (`spikes/s68-l7-l9-diagnosis/split-limits.mjs`, output committed
beside it) re-read the 492 E and 218 O pairs — and, in the same pass, the 1,455 A and 145 P pairs —
against the same vscode source and asked each rule's own question. Its self-test puts all 17
known-positive fixture pairs in the read-now bin (5 E, 4 O, 6 A, 2 P) and the one negative shape
(`Set<Tool>.forEach`) in the not-read bin, so the counts below are measured.

**E: 1 of 492 read.** 436 pairs (88.6%) are a member of another file; 37 have no written receiver
type; 8 are a call result or a dotted receiver; 6 are the same class's getter; 1 is an implemented
interface's property; 3 are not member calls. The one read is `standaloneServices.ts`, where
`StandaloneConfigurationService` declares the `Event<IConfigurationChangeEvent>` member and the
constructor parameter property is typed `StandaloneConfigurationService`, so the call is same-file. The
fixture's forms are forms the rule reads, but vscode mostly writes the same-file declaration as a
getter or on the interface the class implements, which `recordEventTypes` does not read. Cross-file
`type_args` is the half that matters here: 1.88% of vscode's 23,201 lacking pairs.

**O: 0 of 218 read.** 101 pairs (46.3%) are a named type in another file — 75 of them the
`createEditorServices` test helper, whose only declaration in the tree is `fixtureUtils.ts`; 49 (22.5%)
are a same-file intersection `IAction2Options & { run: … }`, which the rule refuses because the
annotation is not an `object_type`; 40 are object literals that are not a direct call argument (another
position, nested, or `new`); 22 are another file whose parameter writes no type, another type, an
intersection or a union; 6 are `super(…)` or a callback that is not a property. No declaration among the
218 writes the whole parameter as an inline type literal. The named/compound-type limit covers 162 pairs
(74.3% of O).

Together the E and O limits are 598 pairs: 2.6% of vscode's lacks and 0.25% of its 236,349 judged pairs.

**A: 408 of 1,455 read (28.0%).** 298 are a `this.field` and 110 a parameter written in a plain array
form. 300 have a local with no annotation, 195 a dotted receiver, 194 a call result, 79 a field with no
annotation, 65 a local with an annotation (the rule binds no local), 67 a name not found in scope, 39 an
inherited field, 31 a written non-array type, 26 `reduce`, and 27 the remaining forms. The written
plain-array form is the rule's whole reach; 833 pairs (57.3%) are a receiver it does not bind.

**P: 29 of 145 read (20.0%).** 18 are a parameter and 11 a `this.field` written `Promise<X>`. 77 (53.1%)
are a call result — what a promise-returning call holds is its return type, which this rule does not read;
10 are a local with no annotation, 10 a dotted receiver, 10 a field with no annotation, 5 a written
non-`Promise` type, and 4 the remaining forms.

Across the four measured classes the rules' conditions hold for 438 of L7's 3,620 pairs (12.1%): 1.89% of
vscode's 23,201 lacks and 0.19% of its judged pairs. These are condition counts on each pair's first call
site, not a re-scored card.

## What the batch reads on vscode, measured 2026-10-19

s68 recorded "no vscode re-index" among what it did not do. This closes it. The corpus was indexed
with the build carrying R-20/R-21/R-24/R-27, D314–D320 and D321's fix — 10,180 files, +182,876
chunks, the same file and chunk counts as s64 — and scored against the s64 card. The two cards'
`corpus_hash` and `program_files_hash` are identical, so the reference is the same program. The s64
card predates two fields the scorer now reads (`scored_files`, `repeated_symbol_keys`), so `compare`
refuses it ("the first scorecard does not record the files it scored") and its `pass` flag is not
usable; the bucket deltas below are read directly.

The whole batch moved, not the callback stages alone: `POTENTIAL_CALL` agree **+3,353**, lacks
−3,353, mast +3,359; `EXTENDS` +24 and `IMPLEMENTS` +37, all `lacks -> agree`; no `unjudged` and no
`extra`. Of s68's 3,620 L7 pairs, **1,253 now agree**: A 370, D 201, E 414, G 21, M 74, O 129,
P 23, V 21. The split's condition count for the four measured classes was 1,030 (A 408, E 437,
P 29, O 156); the measured 936 in A/E/P/O is smaller because the split counts a condition at the
first call site, name-based, while the resolver must also place the declaration and the class.

Two measured negatives, recorded rather than passed:

- **No pair agreed and then lacked** after D321. On the first re-index, seven did — five named and
  two duplicate-row keys — and D321's row carries the reproduction, the cause (the deferred
  callback's re-walk lost the parameters of the functions it is written inside) and the pin. The
  final card has none.
- **Six edges are newly stored that the reference does not name.** Five are calls the compiler
  resolves through a `hasModel(): this is IActiveCodeEditor` (or `IActiveNotebookEditor`) narrowing:
  mast names the receiver's declared interface (`ICodeEditor`, `INotebookEditor`) and the compiler
  names the narrowed one. The sixth is a namespace-import call into `marked.js` where the reference
  names `marked.d.ts`. The method and the receiver are the same; the declaration site differs.
  mast has no flow narrowing, and resolving the declared type is the rule. These are reference
  mismatches, not calls placed on the wrong receiver, and they are why no pass is claimed on this
  card.

## Instrumentation and bars

- **Fixtures** under `eval-suite/fixtures/resolver-shapes/packages/`, one per shape, with its
  ledger row on the same commit (the rule the corpus already follows): `callback-parameter` (D,
  A-written, P), `event-listener` (E), `object-literal-argument` (O). Each carries the calls that
  must agree and the negative shapes that must keep storing nothing (a callback parameter that
  shadows a name; an outer declaration that is generic; an argument at the wrong position).
- **Pins**: a new `callback-parameter-edges.test.ts`, red first for each stage, plus companion
  negative tests.
- **Measurement**: the four committed baselines before and after, as for R-20/R-27/R-24 — `shapes`
  must gain the new fixture's agreeing pairs and nothing newly wrong; n8n `9d9e9bf9` is scored on
  the same prepared corpus and the movement recorded. `replay-check` on this repository and nest,
  then `pnpm gate`.
- **Bar**: nothing that agreed is lost and nothing is newly wrong, on every corpus. A stage that
  cannot reach its shape without a wrong edge is stopped and recorded as "not read".

The bar was checked on 2026-10-19 with the build carrying D314–D320 and R-20/R-21/R-24/R-27.
`replay-check` passed on this repository (100 commits, 11,794 rows on both paths, no missing or
extra line) and on nest (100 commits, 34,466 rows on both paths, no missing or extra line, 0
extract failures). The instrument's second signal — imported names the resolver never found on the
final tree — is not zero: 1 here (the `sql` template tag in `src/graph/populate.ts`) and 148 on
nest, a list of decorators and framework-injected names such as `Get`, `Req` and `Ctx`. That is the
instrument's own point, that an equal pair of graphs can share a gap; it is recorded rather than
read as a clean zero. Both result files are under `eval-suite/out/`, which is ignored by git.

## What this proposal does not decide

- Which stage is built first (the tracker sets no order; the natural order is D → A → E → P → O,
  each measured before the next).
- Whether `Event`'s call-signature form (`(listener: (e: T) => any) => …`) needs a general answer
  for other generic call signatures. E is written for `Event<X>` only.
