# callback-parameters — L7, the parameter whose type the caller says

**Status:** proposed 2026-10-18; the storage decision is made (F1, below, chosen by the user on
2026-10-18). Stage 1 (D) landed for declarations in the same file on 2026-10-18 — see "What landed"
below, which records why no storage was needed for it and what the cross-file half still needs. This
file states the design and the evidence it rests on.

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
written in the same annotation and is dropped at `declaredTypeIn`. Carrying it as `typeArgs` on
the `TYPED_AS` edge's `member` metadata needs no schema change — `edges.context` is already JSON —
and is read by the same member lookup that finds `Event` today.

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

Stage 1's **same-file half**, as D314, pinned by `callback-parameter-edges.test.ts` and the
`callback-parameter` package in `fixtures/resolver-shapes`.

The extractor has no store: `extractEdges` is given one file's tree and nothing else. A
declaration in that file is therefore read directly (`declarationsOfFile`, once per parse), and
`callbackParametersIn` matches each function-valued argument to the parameter at its position.
`collectCallSites` seeds that function's parameters through `bindCallbackParameters`, by position
and only where the function writes no type of its own. **No storage was needed for this half**, so
F1's `params` key is not written yet. Writing it without a reader would be unpaid-for code; it
belongs to the cross-file increment, which is the increment that can read it — at write time, in
`populate.ts`, where the DB is open and where `through` chains and `receiverAwaited` are already
settled.

Measured on the four baselines (the accepted cards are the ones committed with D314): `shapes` +28
agreeing `POTENTIAL_CALL`, +5 `PARENT_OF`, 3 `lacks` by design; `mast` +34, all among the new
helpers; `packages/core` unchanged; `packages/cli` +4 `lacks -> agree`. Nothing lost, nothing
newly wrong.

Not read by this half, and named in D314's row: a declaration in another file, a type parameter
the callee infers (G/V/N-generic, out of scope), a union or object-type annotation, a destructured
or defaulted callback parameter, and `Promise.then` (P).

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

## What this proposal does not decide

- Which stage is built first (the tracker sets no order; the natural order is D → A → E → P → O,
  each measured before the next).
- Whether `Event`'s call-signature form (`(listener: (e: T) => any) => …`) needs a general answer
  for other generic call signatures. E is written for `Event<X>` only.
