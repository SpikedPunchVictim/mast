# checker-widening — should `mast index --checker` add every call the compiler can resolve?

**Status:** proposal, 2026-10-09. No product code is changed. Four spikes are run and kept
under [`spikes/`](spikes/); what each file is, is in [`EVAL.md`](EVAL.md). Three decisions
are asked for at the end. No ADR yet.

ADR 020 held this in reserve: "Widening `--checker`, by its own proposal and spike". The idea
was to change the pass from "look again at the potential matches the resolver could not
link" to "store every call pair the TypeScript compiler has", as an opt-in full pass.

**The short answer.** The spikes do not support building the wide pass next. They found that
the pass as shipped writes wrong callers and does not finish on n8n, and that about half of
the gap it was meant to close on n8n is decorators, which the resolver can read without the
compiler.

Terms used below. A **call pair** is "declaration A calls declaration B", written
`path:A > path:B`. The **reference** is the compiler's own set of call pairs for the same
files, as `eval-suite/graph-scorecard.mjs` computes it. A pair **agrees** when mast stores it
and the reference has it, is **wrong** when mast stores it and the reference puts the call
somewhere else, and is **lacking** when the reference has it and mast does not.

## What was looked for first

- `eval/spikes/checker-edges/REPORT.md` (2026-07-15), the spike the shipped pass came from.
  It measured 25 projects and 762 files, 21.8 s and 2.45 GB with every program held at once,
  and a payoff of 19 of 50 sampled potential matches. Its sample counted a call "nearest the
  original range" within five lines of a chunk as a hit for that chunk. That rule is D154
  below.
- `MAST_SPEC.md` §10.3.2, what the pass guarantees today.
- ADR 020 and `resolver-shapes/PROPOSAL.md`: better no edge than a wrong one; the heuristic
  resolver stays the default; the D121 review read that the pass "takes one row of a name"
  and did not run it.
- `FINDINGS.md` §1, §3 and §4: nothing there is about the checker, call pairs or the
  compiler. Nothing in §3 (dead hypotheses) is re-proposed here.
- `.history/004` (the archived plan the pass was built from) was not re-read beyond the
  report above.

## What was measured

All on n8n `9d9e9bf9` (13,985 files indexed, 13,422 of them TypeScript, 45,834 stored call
edges, index built by `14a67bf`), TypeScript 5.9.3, single runs on a machine doing other
work. Times are not a benchmark.

### 1. What a pass over every project costs (`spikes/s1-cost-yield/`)

The scorecard was run once per tsconfig project the shipped pass would visit, one process
per project. It builds one compiler program and scores everything mast stores, so its time
is an upper bound for a pass that only resolves calls.

| | |
|---|---|
| Projects found | 81, and 4 base configs skipped |
| Projects scored | 80 |
| Time, summed over the 80 | 239.5 s (median project 2.1 s; `packages/cli` 19.0 s) |
| Largest peak memory of one project | 1,568 MB resident; 6 projects over 1,000 MB |
| The 81st project | the root `tsconfig.json`, 19,018 files: out of memory after 66.6 s (94.5 s in the first run) |

### 2. How much the stored graph lacks (`spikes/s1-cost-yield/n8n.json`)

Over the 80 projects, counted over the union of keys:

| | Call pairs |
|---|---|
| Stored, and the compiler agrees | 45,789 |
| Stored, and the compiler has the call elsewhere (wrong) | 0 |
| Stored, not judged | 4 |
| Lacking | 14,509 |

So mast stores 45,789 of the 60,298 pairs the reference has (76%), and none of what it
stores is wrong. The lacking pairs are concentrated: `packages/@n8n/typeorm` 5,585,
`packages/cli` 4,955 and `packages/@n8n/db` 1,699 are 12,239 of the 14,542 counted per
project.

By how the call is written:

| Written as | Agree | Lacking |
|---|---|---|
| `f()`, callee in another file | 11,377 | 7,188 |
| `expr.m()`, another file | 8 | 3,637 |
| `ident.m()`, another file | 1,593 | 2,871 |
| `this.field.m()`, another file | 7,725 | 612 |
| everything in the same file | 18,986 | 182 |
| `new X()`, `this.m()`, `super.m()`, another file | 6,100 | 19 |

On this repository the same scorecard has 926 agreeing and 28 lacking (3%), so the size of
the gap is a property of the code base and not a constant.

### 3. What the lacking pairs are (`spikes/s4-what-the-lacking-pairs-are/`)

7,188 lacking `f()` calls of a name from another file was not expected: that is the
resolver's first rule. The calling file's import rows say why.

| What the caller's imports say about the callee | Lacking pairs |
|---|---|
| A row lists the name and resolves to another file (a re-export on the way) | 5,377 |
| A row lists the name and resolves to the callee's file | 5,155 |
| No row resolves to the callee's file or lists the name | 2,881 |
| A row resolves to the callee's file and does not list the name (namespace or default import) | 914 |
| Caller and callee are one file | 182 |

In 10,532 of the 14,509 the name is imported and the import is resolved. Of the 7,548
lacking pairs whose callee is a top-level name, **7,047 have that name written as a decorator
(`@name`) in the calling file**: 6,289 from a class, 752 from a method, 6 from a function.
`@Entity`, `@Column`, `@PrimaryGeneratedColumn` and `@Service` are 3,957 of them. The
compiler counts `@Service()` on a class as a call from the class to `Service`. The resolver
does not read a decorator as a call.

This count is a text match on the calling file (the file contains `@name`), not a parse. It
says the file uses the name as a decorator, not that each pair is that decorator.

What is left after decorators is about 7,462 pairs (12% of the reference), nearly all calls
of a member on an expression or a variable whose type the resolver does not know. Those are
what a compiler is needed for.

### 4. What the shipped pass does on n8n (`spikes/s3-existing-pass-on-n8n/`)

`mast index --incremental --checker` on a copy of the index:

- It did not finish. `JavaScript heap out of memory` after 319.5 s, exit 134, 2,495 MB
  resident (D153). My reading is that it died in the root project; it prints no project
  name without `--show-progress`.
- Before it died it wrote 5,591 `checker` edges and 417,089 verdict rows.

The scorecard was then run over the index it left (`n8n-after-the-existing-pass.json`):

| The 5,591 `checker` edges | |
|---|---|
| The compiler agrees | 756 |
| To a class, where the compiler has the class's constructor from the same caller (D155) | 1,814 |
| Not judged | 3,021 |

The 3,021 were read against the source. The pass looks for a call of the name from five
lines above a chunk to five lines below it and writes the edge from the chunk's own symbol.
`cleanup > touchFile` is stored with the call on line 32; `cleanup` is lines 35 to 37, and
the call is in `init` (D154). Counted from the stored call line:

| Corpus | `checker` edges | Call line outside the caller's own lines | From a symbol to itself |
|---|---|---|---|
| n8n (run did not finish) | 5,591 | 2,637 (47%) | 1,196 |
| directus `9dca3724a6` (14.4 s, 724 MB, exit 0) | 779 | 347 (45%) | 128 |
| this repository (7.1 s, 534 MB, exit 0) | 56 | 39 (70%) | 16 |

So the pass closed 756 of n8n's 14,509 lacking pairs (5%) and wrote at least 2,637 verified
callers that do not call.

### 5. How long a `checker` edge lives (`spikes/s2-checker-edge-lifetime/`)

On a four-file fixture:

- A third file changes what a call resolves to. `index --incremental` keeps the old edge,
  and `index --incremental --checker` then stores the new one beside it (D150).
- A full `mast index` without `--checker` removes every `checker` edge and prints nothing
  about it (D151).
- `make().persist()` is never a candidate: the pass searches for the method by its
  qualified name, `Bravo.persist`, which the call does not contain. Zero edges upgraded.
  This is the largest class of lacking pairs in section 2 (`expr.m()`, 3,637), and the
  shipped pass cannot reach it. Measured on this one fixture; the reason is read from
  `runCheckerPass`.

### A defect in the instrument, fixed here

The first run of spike 1 had 70 wrong pairs. All were right edges into packages three
directories deep (`packages/testing/test-impact`), which the scorecard did not map to source
(D152). Fixed with a test; the four baselines keep every key. The numbers above are from the
run after the fix.

## Defects filed from this work

| Row | Sev | What |
|---|---|---|
| D150 | S0 | A `checker` edge outlives a change in a third file, and is not removed by running the pass again |
| D154 | S0 | The pass names as caller a declaration within five lines of the call |
| D155 | S1 | The pass stores the caller of `new X()` on the class when the class declares a constructor |
| D151 | S2 | A full index without `--checker` silently removes every `checker` edge |
| D153 | S2 | The pass runs out of memory on n8n |
| D152 | S1 | The scorecard scored right edges as wrong for packages three directories deep. Fixed |

## What is proposed

In this order. Each step is its own change with its own tests and scorecard run.

**P1. Stop the shipped pass writing wrong callers (D154), and make its edges removable
(D150).** Both are severity zero in a pass a user can turn on today. For D154 the smallest
change is to accept a call only on a line inside the candidate chunk's own lines; a call in
the padding belongs to a neighbour, which has its own candidate. For D150 see decision 2.
D155 (store against the constructor, as rule 9 does) and D153 (do not build a program for a
project every file of which another project already covers, or say which project failed and
go on) belong with it.

**P2. Read a decorator as a call, in the heuristic resolver.** The name is imported and the
import row is resolved, so rule 1 places it with no compiler. On n8n this is up to 7,047
pairs, about half the gap. It needs its own short spike first: count by a parse instead of a
text match, decide whether `@Injectable` with no parentheses counts (the compiler's
reference decides for the scorecard), and find a second repository that uses decorators.

**P3. Only then, the wide pass, for member calls.** What remains is about 7,462 pairs on n8n.
If built, the spikes say it should not reuse the candidate search: it should walk every call
expression of a project's files, take the caller from the syntax tree, take the callee from
the compiler's resolved signature, and map both ends to symbol rows by file, name and line,
as the scorecard's reference does. Cost on n8n is in section 1: about 4 minutes summed, 1.6
GB for the largest project, and a rule for the root project. Kept in reserve until P1 and P2
are done and the remaining gap is measured again.

## Decisions asked for

1. **Is the order P1, P2, P3 right?** The alternative that was asked for is to build the wide
   pass now. I recommend against it: it would be built on a pass that has two severity-zero
   defects, and half of what it would add on n8n does not need it.

2. **How long does a `checker` edge live (D150, D151)?**

   | # | Rule | For | Against |
   |---|---|---|---|
   | L1 | Any index run that rewrites a file removes every `checker` edge and verdict, and says how many; the pass is a snapshot of one tree | Always right. A few lines. Makes D151 the documented behaviour | In a served session the edges are gone at the first edit, until the pass is run again |
   | L2 | Remove the `checker` edges of the files that import the changed file, directly or through others | Keeps most edges through an edit | A type can also change through a global or ambient declaration, which no import row records. Needs the import closure at index time; cost not measured |
   | L3 | Keep the edge and mark it stale in the answer | Nothing is lost | A new signal in every caller-reading tool, and a stale edge is still listed as verified |

   I recommend L1. It is the only one that cannot leave a wrong edge, and it can be relaxed
   to L2 later with a measurement.

3. **Fix the shipped pass, or withdraw its edges?** Fixing D154 as in P1 is small. The
   alternative is to stop the pass writing edges at all until P3, and keep only its verdicts,
   which remove matches that are not calls. On n8n 756 of its 5,591 edges were right. I
   recommend fixing it: the right edges are real, and P3 would replace the mechanism anyway.

## Not measured

- A second repository for sections 1 to 3. The directus copy has no `node_modules`, every
  tsconfig there fails to resolve `@directus/tsconfig`, and the scorecard refuses such a
  reference. The vscode copy has none either. Only this repository gives a second number,
  and it has no decorators.
- The exact number of decorator pairs (section 3 is a text match).
- The time of a pass that only resolves calls, and any timing on a quiet machine.
- Peak memory of one process visiting the 80 projects in turn. Each project had its own
  process here, so 1,568 MB is the largest single program, not a pass.
- Which project the shipped pass died in on n8n.
- D150 under `mast serve` (the watcher and the reparse on read).
- How many of the 3,021 unjudged `checker` edges on n8n are wrong beyond the 2,637 whose
  call line is outside the caller. The count is a lower bound: a chunk's lines are the
  declaration's own.
- Whether verdicts (not edges) are ever wrong because of the same five-line window.

## Decisions taken, 2026-10-09

All three recommendations were accepted: the order P1, P2, P3; lifetime rule L1; fix the
shipped pass.

## P1, done

One change, because the four defects meet in `runCheckerPass`. Measured on n8n `9d9e9bf9`
with the index of `14a67bf` and the pass of this commit
(`spikes/s3-existing-pass-on-n8n/after-the-fix/`, `spikes/s1-cost-yield/n8n-after-the-fixed-pass.json`):

| | Shipped pass | After P1 |
|---|---|---|
| Finishes | No: heap out of memory at 319.5 s, exit 134 | Yes: exit 0, 375.7 s |
| Maximum resident memory (`time -l`, bytes / 10^6) | 2,495 MB at the crash | 1,571 MB |
| `checker` edges | 5,591 | 754 |
| Call written outside the caller's own lines | 2,637 | 0 |
| Agree with the compiler | 756 | 734 |
| Wrong by the compiler | 1,814 | 0 |
| Not judged | 3,021 | 20 |
| Call pairs the graph has, of the compiler's 60,298 | 45,789 before the pass | 46,523 |

The times are not comparable with each other or with a quiet machine: the load average was
14 to 40 during the second. A second run of `s1` for timing (`n8n-second-run.json`, 248.4 s
summed against 239.5 s) reproduced every count and was also taken under load.

What changed, by defect:

- **D154.** A call is looked for on the candidate's own lines, and the edge is written from
  the innermost declaration around it. The second half was not in the proposal: 387 of the
  shipped pass's edges on n8n were from a class for a call inside one of its methods.
- **D155.** A constructed class's edge goes to its constructor, as rule 9 does.
- **D153.** `spikes/s5-root-project/`: n8n's root project names 19,018 files and is given 110.
  A program is built from the files its project is given, and a file goes to the deeper of
  two projects that name it.
- **D150, D151 (L1).** Every write of a file removes all `checker` edges and verdicts, and
  `mast index` and `mast_reindex` report the counts. This reverses the second half of T6 of
  `adr/proposals/incremental-graph-correctness/`, which kept a caller's rows about files
  that did not change; its log has the entry.

A review of the change before commit found four gaps, each reproduced with a failing test
and fixed: a second pass kept the first's edges; a file written while a pass is classifying;
a one-line class; and file ownership following discovery order.

Left open:

- 19 of the 20 unjudged edges are a decorator on a method, stored from the class. P2's spike
  has to say whose call that is.
- A re-parse on read between the pass's check and its inserts in one batch is not seen.
- The watcher and the re-parse on read remove the results without saying so; `mast_status`
  does not show whether any exist.
- Not measured: the pass on a second repository after the fix, what L1's delete costs a full
  index, and timing on a quiet machine.


## P2, done (2026-10-09)

The resolver reads a decorator written as a call. Spike first (`spikes/s6-decorators/`),
then the change.

### The spike: three questions, two repositories

Prior decisions checked: `FINDINGS.md`, the ADRs and the other proposals do not mention
decorators. The only earlier statement is the boundary D098 left in the extractor ("does
not descend into ... decorators"), which records that they were not read and gives no
reason.

`decorators-by-parse.mjs` parses every file that is the caller of some call pair and matches
each decorator to its pair by file, caller name and callee name. It replaces section 3's
text match. The second repository is nest `c3bc75c97`, which declares its decorators in the
repository and maps its packages with `paths`, so the scorecard builds a reference for it
without `node_modules`.

| Measured, before the change | n8n `9d9e9bf9` | nest `c3bc75c97` |
|---|---|---|
| Lacking call pairs | 13,775 (after the fixed pass) | 1,359 |
| Of them, a decorator written as a call | 6,806 | 961 |
| Of them, a call inside a decorator's arguments | 54 | 44 |
| Decorators with no parentheses, in the calling files | 432 | 12 |
| Of those, with a call pair in the reference | 0 | 0 |

The text match had 7,047 on n8n; the parse has 6,806.

1. **How many.** 6,806 of 13,775 on n8n (49%), 961 of 1,359 on nest (71%).
2. **Whose call.** The nearest declaration with a symbol, as for every other call. On a
   class or a field (a field has no symbol) it is the class: 2,396 and 3,658 pairs on n8n,
   515 and 20 on nest. On a method, an accessor or a parameter it is the member: 599, 3 and
   150 on n8n, 201, 0 and 225 on nest. No lacking pair has a member decorator's call from
   the class.
3. **`@Injectable` with no parentheses.** Not a call for the reference: none of the 444
   sites has a pair. The compiler does treat a decorator as call-like, but the scorecard
   counts call and `new` expressions only, so an edge for a bare decorator would be one
   nothing judges. Not stored. It is in reserve until the reference counts them.

The script matches by name, so `@X()` would claim a lacking pair to any `*.X` from the same
caller; no key held more than one pair on either corpus. An aliased import
(`import { Body as B }`) is never matched, which weakens the zero in the last row.

### The change

`emitDecoratorEdges` in `src/ast/extractors/typescript.ts`: a decorator whose expression is
a call is read as a scope of its own, with the calls in its arguments, from the class (class
and field decorators) or the member (method, accessor, constructor and parameter
decorators). It is given no class bindings, so `this` in the arguments is not the instance.
No schema change, no new resolution label: the edge is placed by the rules a bare call is.

| Measured, final build | Before | After |
|---|---|---|
| n8n: call pairs that agree, of the compiler's 60,298 | 45,789 | 52,857 |
| n8n: wrong, extra | 0, 0 | 0, 0 |
| n8n: unjudged | 4 | 4 |
| n8n: stored call edges | 45,834 | 52,902 |
| nest: call pairs that agree, of 4,022 | 2,663 | 3,664 |
| nest: wrong, extra | 0, 0 | 0, 0 |
| nest: unjudged | 11 | 11 |

n8n is 80 tsconfig projects scored one at a time with the root project skipped, as in `s1`.
The four committed baselines pass `compare`; `mast`, `n8n-core` and `n8n-cli` are replaced
(`n8n-cli`: 1,862 pairs from lacking to agreeing; `shapes` is unchanged).

Decorator pairs still lacking on n8n: 19, all through a namespace import
(`@TypeOrm.Entity()`), which the resolver does not read. On nest: none. A full index of n8n
took 92.6 s and 494 MB with the change, on a loaded machine; there is no number for the
build before it under the same load, so what the change costs an index is not measured.

### The pass and decorators (D157)

The 19 unjudged `checker` edges P1 left were a method decorator's call stored from the
class: `@BeforeInsert()` above `beforeInsert()`. The method's chunk starts at its name, so
the decorator is on the class's lines only, and the class is a potential match because the
identifier index holds its member name and does not tell `beforeInsert` from
`BeforeInsert`. `classify` now reports the line of the member a decorator is on, and the
pass writes the edge from the candidate's member on that line, or none.

A review before commit found the first form of that fix, which looked the member up by
name, wrong in four shapes, each reproduced with the real compiler and now a test: a getter
and a setter of one name, a static and an instance method of one name, a private or
computed name, and a class nested in the candidate. It also found a comment between a
decorator and its method losing the decorators above the comment in the resolver (two pairs
on n8n), fixed the same way.


The pass on the final build (`spikes/s6-decorators/pass-after-p2/`,
`n8n-after-with-the-pass.json`), measured:

| n8n, with the pass | |
|---|---|
| Call pairs that agree, of 60,298 | 53,331 |
| Wrong, extra | 0, 0 |
| Unjudged | 4 |
| `checker` edges | 474 |
| Of them agreeing, wrong, unjudged | 474, 0, 0 |
| Each with its call line inside a chunk of its caller | 474 |
| The pass | 286 s, 1,909 MB maximum resident size, on a loaded machine (216 s in the run before) |

The pass adds 474 pairs to the 52,857 the resolver has. The first scored run of the pass
after P2 had 475 `checker` edges and one unjudged. That one was not a decorator: an ordinary
call in a setter, stored from the getter of its name (D159). With that fixed the setter's
call is the edge the resolver already stores, so the pass writes 474.

### Left open after P2

Found and not fixed:

- **D156**, fixed 2026-10-10 (below): `mast_callers` and `mast_rename_impact` listed a
  verified caller a second time as a potential match. More decorator edges make more
  verified callers, so P2 made it more visible; it did not cause it.
- **D158**, fixed in part in its own commit (`adr/proposals/watcher-descriptors/`): a `mast serve` holds one open file per watched file. Found because it
  stopped this work's tests; it is not part of the resolver.
- A decorator with no parentheses has no edge (reserve, above).
- A decorator factory held in a constant (`const Get = RouteFactory('get')`) has no symbol,
  so `@Get()` has no edge to it, and a type of the same name declared beside it takes the
  lookup (`MAST_SPEC.md` §10.3.1).
- `@(expr)()` and a decorator through a namespace import (`@TypeOrm.Entity()`, the 19 pairs
  above) are not read.
- The pass reads one call per candidate, and reaches a member's decorator only when the
  class is a potential match for the queried name, which happens when a member is named
  like the decorator without regard to case. A decorator on a member of a class nested in
  the candidate gives no edge.

Not measured:

- What the change costs an index, on a quiet machine. A direction was measured later
  ("What P2 costs an index", below).
- A monorepo with `node_modules` installed. One small app was run later ("A corpus with its
  packages installed", below).
- A third repository. The directus and vscode copies were not scored for P2.
- JavaScript. Both corpora are TypeScript; a decorator in a `.js` file goes through the same
  code and is covered by no test or measurement.


## The forms P2 does not read, measured (2026-10-09)

Three forms were left as "not read" with no number beside them. `spikes/s9-decorators-not-read/`
resolves every decorator and call with the compiler and records what the callee's declaration
is. It counts **sites**, not call pairs, and it is not the scorecard: nothing here says an
edge would agree. nest is its one root project (971 files). n8n is six of its 80 projects
(`cli`, `db`, `core`, `decorators`, `api-types`, `config`; 5,936 files, 127,469 calls and
`new`s that resolve into the corpus), with a cruder package mapping than the scorecard's.

| Sites, by what the callee is | n8n, six projects | nest |
|---|---|---|
| `@name(...)` and `@a.name(...)`, all | 4,446 | 1,042 |
| of them, to a constant that holds the result of a call | 587 | 189 (and 12 to a constant that holds another name) |
| `@name` with no parentheses, all | 455 | 12 (each `@a.name`, a property) |
| of them, to a function | 14 | 0 |
| of them, to a constant holding a function | 199 | 0 |
| of them, to a constant that holds the result of a call | 240 | 0 |
| A call or `new` of a top-level constant that holds the result of a call | 365 | 2 |
| A call or `new` through a namespace import, of something declared in the corpus | 309 | 0 |
| A decorator through a namespace import | 0 | 0 |

What it says about each:

1. **A decorator factory held in a constant** (`export const Get = createMappingDecorator(...)`)
   is the largest of the three: 587 called decorators and 240 bare ones on n8n, 201 on nest.
   A top-level constant that is not a function has a chunk and no symbol row, so no edge can
   end on it, and the scorecard's reference has no pair for it either: the gap is invisible
   to the instrument. Reading these needs a symbol for such a constant, which changes what
   `mast_search`, `mast_signature` and `mast_exports` return. That is a decision about the
   symbol set and is not taken here.
2. **A decorator with no parentheses** names something that has a symbol at 213 sites on
   n8n and none on nest. An edge for one needs the scorecard's reference to count a
   decorator as a call first. 240 more are blocked on item 1. It stays in reserve: one
   corpus, and it changes what the instrument counts.
3. **A namespace import** carries no decorator in these projects (the 19 pairs found earlier
   are in projects not read here), and 309 ordinary calls on n8n. It is not a decorator
   question; it is the namespace-import work already next in the order.

## A corpus with its packages installed (2026-10-09)

`spikes/s8-installed-packages/`: nest's `sample/01-cats-app` (19 files indexed), copied, with
`npm install --ignore-scripts` (793 packages). Scored with `node_modules` in place and again
with it moved aside:

| | Program source files | Call pairs: agree, wrong, lacks, extra, unjudged |
|---|---|---|
| With `node_modules` | 828 | 4, 0, 0, 0, 0 |
| Without | 189 | 4, 0, 0, 0, 0 |

The app's 24 decorators are all imported from `@nestjs/common` or `class-validator`, except
`@Roles(...)`, which the app declares as a constant holding the result of a call. None has
an edge and none has a pair in the reference, with the packages or without: the index holds
no symbol under `node_modules`, and the reference counts a pair only when both ends have
one. Installing the packages changes what the compiler resolves and nothing that is scored.
One small app; a monorepo with its packages installed was not run.

## What P2 costs an index (2026-10-09)

`spikes/s7-index-cost/`: n8n indexed from nothing by the build of `0cfcfcd` and by the build
after P2, in turn, three rounds, so both meet the same load. The machine was not quiet: the
load average was between 16 and 94 when the runs began.

| Round | Before: wall, max resident | After: wall, max resident | Load at start, before / after |
|---|---|---|---|
| 1 | 169.5 s, 519 MB | 223.7 s, 388 MB | 16.1 / 24.9 |
| 2 | 112.7 s, 583 MB | 135.5 s, 483 MB | 22.3 / 22.3 |
| 3 | 138.3 s, 485 MB | 181.7 s, 455 MB | 17.8 / 93.7 |

The build after P2 was slower in each round, by 32%, 20% and 31%. Round 2 is the only one
where both runs began under the same load, and it has 20%. Memory did not rise in any
round. Both builds index 13,985 files into 73,385 chunks; the call edges are 45,834 and
52,902.

This is a direction and not a figure. Three rounds on a loaded machine do not separate a
20% cost from a 30% one, and where the time goes was not profiled: 7,068 more edges is 15%
more edges, and every decorator is one more scope walked. A run on a quiet machine, and a
profile, are owed before the number is quoted anywhere.

## Calls through a namespace import (2026-10-10)

Next in the agreed order after P2. Before it, `import * as ns from './x'; ns.f()` stored no
edge: the import row has no names, so nothing placed `f`.

### The spike (`spikes/s10-namespace-imports/`)

`sites.mjs` asks the compiler, for every call and `new` whose callee is a chain of names
rooted in a module namespace, what is called. Sites, not pairs. Callees declared in the
corpus only.

| | n8n, six projects | vscode | directus `api` | nest | this repository |
|---|---|---|---|---|---|
| Calls and `new`s read | 391,673 | 803,996 | 63,561 | 8,277 | 4,729 |
| `ns.f()` through `import * as ns`, to a function or a constant holding one | 303 | 14,227 | 2 | 0 | 0 |
| `ns.f()` through `import * as ns`, to another kind of constant or binding | 5 | 1,067 | 12 | 0 | 0 |
| `new ns.C()` through `import * as ns` | 1 | 1,037 | 0 | 0 | 0 |
| `ns.a.f()` and deeper through `import * as ns` | 0 | 1,087 | 0 | 0 | 0 |
| `ns.f()` where `ns` is a named import of a namespace another file exports | 746 | 0 | 0 | 0 | 0 |
| Type references written `ns.T` | 67 | 6,678 | 0 | 0 | 0 |

Three things the first count (309 on n8n, in s9) did not show:

1. **It is a vscode-sized gap, not an n8n-sized one.** n8n writes named imports. vscode
   writes `import * as dom` throughout: 15,264 sites of the two simple forms.
2. **n8n's larger namespace form is another one.** 746 sites go through
   `import { NodeHelpers } from 'n8n-workflow'`, where the package's index file has
   `export * as NodeHelpers from './node-helpers'`. mast stores nothing for that line
   (D096), so the rule below cannot place these. Not built here.
3. **Nearly all of it is declared in the imported file** (vscode: 14,137 of 14,138 calls
   to a function). The re-export chain matters on n8n only (73 of 303).

### The change

Rule 11 of MAST_SPEC §10.3.1. The extractor collects the file's namespace imports by local
name. A call `ns.f()` or `new ns.C()` whose `ns` is one of them, and is not a local, a
parameter or a nested function's parameter at that point, is recorded as a call of `f`
(`resolution` `import`) or a construction of `C`, with the import's module. From there it
is placed as a named import of the same name is: the import row gives the file, and the
lookup follows re-exports. Nothing new is stored and the schema is unchanged.

`new a.B()` was not parsed at all before. It is now parsed, and read through a namespace
only.

Tests, each seen failing first: nine in `call-edges.test.ts` (the two forms, a method
scope, an import with a default beside the namespace, three kinds of shadowing, the member
of a member, `new a.B()` on a named import) and four in `reexport-shapes.test.ts` (the
imported file with a decoy beside it, a star re-export, an incremental run after the
imported file is edited, an external module). The P2 test that pinned `@orm.Entity()` as
not read now pins it as read. Two checker test files used a namespace import as their
example of a call the heuristic resolver does not read; they now use a namespace another
file exports, which it still does not.

### Measured

| Corpus | Call pairs that agree, before | after | Wrong | Extra |
|---|---|---|---|---|
| n8n, 80 projects (`s1/run.mjs`) | 52,857 | 52,982 (+125) | 0 | 0 |
| vscode `src/tsconfig.json` (scorecard) | 139,715 | 143,957 (+4,242) | 47 → 53 | 0 |
| shapes corpus, `namespace-import` | 1 | 6 | 0 | 0 |
| this repository | no pair moved | | | |

On vscode 4,242 pairs went from `lacks` to `agree` and none that agreed was lost
(`vscode-cards-summary.json`). `compare` still fails there, on 6 newly wrong and 4 newly
unjudged edges. Both were run down on a fixture scored by the build before and the build
after (`js-beside-dts.sh`):

- **The 6 wrong** all end in `src/vs/base/common/marked/marked.js`, which has
  `marked.d.ts` beside it. The compiler names the declaration file and mast names the
  file the code is in. The build before gives the same verdict for a named import of such
  a module. It is the scorecard's, filed as D162, open; the edges are to the right
  functions.
- **The 4 unjudged** are tagged templates, `css.inline\`...\``. tree-sitter reads a tagged
  template as a call, so mast stores an edge, and the reference does not count one. The
  build before does the same for a bare `inline\`...\``. A tagged template does call its
  tag; this is a gap in the reference, noted with the other scorecard gaps.

vscode was indexed and scored with nothing installed. Its 9,643 pairs still lacking under
`ident.m()`, other file, were not broken down.

### The review, before the commit

A reviewer was given the diff and asked to find where the rule is wrong. Each finding was
reproduced as a failing test before anything was changed.

- **An incremental run left the importer's edges out of date.** An incremental run finds
  the files to resolve again by the names their import rows list, and the row of a
  namespace import lists none. In 10 of the reviewer's 28 edits the stored graph differed
  from a full index: two kept an edge to the wrong file (a named re-export pointed at
  another file; the imported file gaining a name its star also supplies), eight lacked
  edges (the imported file, or one behind it, gaining the name). The same edits with a
  named import were equal. Fixed in `findImportersOfNames`: a row that lists no name is
  taken to import every name. Such a row is also what `import './x'` leaves, so a file
  that imports another for its effect is resolved again when that one's exports change;
  this costs time and stores nothing wrong. Nine tests in `reexport-shapes.test.ts`, all
  failing without the fix. This was caught before it was committed, so it has no ledger
  row.
- **Two shadows the scope walk did not know** (D163, older than the rule): a function
  expression's own name, and an `enum` declared in the function. Fixed, four tests.
- **A default export behind a star** (D164, older than the rule, in the placing of every
  imported name): fixed for code that compiles, one test.

Reported and not acted on: wrong edges in code with two declarations of one local name,
which does not compile; a `using` declaration as a shadow, not reproduced here.

### Left open

- **A namespace another file exports** (`export * as ns from`, then `import { ns }`): 746
  sites on n8n, none on the other four. It needs a stored record of what a namespace
  export stands for, which D096 removed because the record it had was wrong. That is a
  new stored row and a decision of its own.
- **`ns.C.m()`**: 1,087 sites on vscode of `ns.a.f()` and deeper, 362 to a function (a
  TypeScript `namespace` inside the module) and 380 to a method. Not read.
- **A type written `ns.T`**: 6,678 references on vscode. A parameter annotated so gives
  its method calls no edge. Not measured as pairs.
- **Not measured:** what the rule costs an index. It adds one map per file and one lookup
  per member call.

## A caller listed twice (D156, 2026-10-10)

`mast_callers` and `mast_rename_impact` left a chunk out of the potential matches only
when it started on the line of a verified caller, and a verified caller's line is its call
line. So the two matched only when the call was on the declaration's first line.

**The spike** (`spikes/d156/overlap.mjs`): the 200 top-level names with the most stored
calls into them and one declaration each, asked of the real tool, on nest and n8n.

| | nest, before | after | n8n, before | after |
|---|---|---|---|---|
| Potential entries | 2,457 | 1,675 | 5,409 | 2,189 |
| ...whose chunk holds a verified call | 692 | 96 | 2,980 | 16 |
| ...naming the file and symbol of a verified caller, not covered | 186 | 0 | 357 | 101 |

Of the chunks holding a verified call before the fix, 39 on nest and 128 on n8n also
mention the name on a line that is not a call of it (an import, a type, a comment, the
name as a value).

**The rule.** A chunk is left out when a direct verified caller's symbol starts on the
chunk's first line, or when the chunk is a later piece of that same symbol and holds the
call line. The first version of the rule, a call line anywhere inside the chunk, would
have dropped a class's chunk for a call in one of its methods; a test pins that it is
kept. A transitive caller covers nothing.

**Given up:** a chunk that is left out and also mentions the name without calling it has
no entry of its own any more. The verified entry names the same symbol.

**Not done:** the 50-row cap is applied to the search hits before this filter, so the
list can be shorter than 50 while `potential_truncated` says more exist. The 101 entries
on n8n and the 96 and 16 chunks still holding a verified call were not examined; a class
chunk around a calling method is one kind that is kept on purpose.

## Two gaps in the scorecard (D162, D165, 2026-10-10)

Both were found by the vscode `compare` of the namespace rule, where right edges stopped
the change.

- **A `.js` with a `.d.ts` beside it** (D162). The reference named the declaration file,
  mast the script. Now a declaration in such a file stands for the script's declaration of
  the same name, when mast has one, and an import of it resolves to the script.
- **A tagged template** (D165). The reference did not visit one, so mast's edge had nothing
  to be compared with. It is now a call of its tag.

Measured, the same index scored by the scorecard before and after
(`spikes/s11-scorecard-gaps/`):

| Corpus | Call edges wrong | Unjudged | Imports wrong |
|---|---|---|---|
| shapes corpus | 4 → 0 | 3 → 0 (the new `tagged-template` fixture) | 1 → 0 |
| vscode `src/tsconfig.json` | 53 → 47 | 5,625 → 5,619 | 43 → 0 |
| n8n `packages/cli` | 0 | 4 → 0 | 0 |
| n8n `packages/core`, this repository | no key moved | | |

Nothing that agreed was lost on any of them. On vscode the 15 pairs the reference had to
`marked.d.ts` became 6 that agree and 9 mast lacks, now named in `marked.js`.

Not examined: the 47 edges still wrong on vscode, and its 5,619 unjudged. Not looked at:
what the checker pass writes for a call into a `.js` with a `.d.ts` beside it.

## A namespace another file exports (2026-10-10): tried, withdrawn

Left open by the namespace rule as "needs a stored record of what a namespace export
stands for". An attempt to do it with no such record was written, measured, reviewed and
taken out before any commit. The patch is `spikes/s12-exported-namespace/first-attempt.patch`.

**What the 746 sites on n8n are.** The spike counted them as "a named import of a
namespace". `packages/workflow/src/index.ts` has `import * as NodeHelpers from
'./node-helpers';` and, further down, `export { LoggerProxy, NodeHelpers, ObservableObject,
TelemetryHelpers };`. The form is an import that is then exported, not `export * as ns
from`. n8n has 139 lines of the `from` form (text search); how many of the 746 sites go
through one was not counted.

**What is already there.** For `import { NodeHelpers } from 'n8n-workflow';
NodeHelpers.getContext()` the extractor records a static call of `NodeHelpers.getContext`
on that import, as for `Class.method()`. It finds nothing because `index.ts` has no symbol
`NodeHelpers`.

**The attempt.** The import row of a namespace import keeps its local name (`aliases`,
`{ "NodeHelpers": "*" }`). When the owner of `Owner.member` did not resolve in the file
the import names, and that file had no symbol called `Owner` and bound `Owner` with a
namespace import, the member was looked up in that import's module.

**Measured, with the attempt.** n8n, 80 projects: 52,982 call pairs that agree to 53,109,
of which 4 are the tagged templates the scorecard now counts, so 123 from the rule; 0
wrong (`spikes/s12-exported-namespace/n8n-after.json`). `packages/core` +17, `packages/cli`
+42. No other corpus has such a site.

**Why it was withdrawn.** A reviewer was asked to find where it is wrong and did; two of
the findings were reproduced here as failing tests before anything was decided.

- *Wrong edges in code that compiles.* The lookup never knew that the file exports the
  namespace. Its guard, "no symbol of that name in the file", is blind to everything mast
  has no symbol for: a `const` object, an `enum`, a TypeScript `namespace`, a name that
  arrives by `export *`. Reproduced: `c-index.ts` is `import * as dom from
  './a-unrelated'; export * from './b-ns';` and `b-ns.ts` exports the real `dom`; the edge
  went to `a-unrelated.ts`. Reported and not reproduced here: the same with `export *`
  of a package, with `export * as dom from`, with `export { other as dom }` where `other`
  is a namespace, and for a typed receiver (`c: Client`, `c.send()`), since the lookup
  serves every `Type.member`.
- *Repair reached unrelated files* (reported, read in the code, not reproduced): a
  namespace's local name joined the changed names, and markers and aliases are looked up
  by name over the whole index, so a common name (`utils`, `path`) pulled in every file
  with a marker of that name and their importers. A file with a namespace import reported
  a changed name on every edit.
- *Incremental unlike full* (reported): when the namespace's module is created after the
  index, and for `import d, * as ns` then `export { ns }`.

n8n scored 0 wrong because it has none of these shapes, not because the rule was right.

**What a rule needs.** A stored fact "this file exports name N, and N is all of module M",
written by the extractor from `export { ns }` of a namespace import and from `export * as
ns from`, which it can both see. Then the lookup asks that fact and nothing else, an
`export *` passes it on as it passes a marker on, and repair follows it from M to the
files that import N from that file. That is a new row and so a decision; it is not taken
here.

**Kept from the attempt.** The local name on the import row. It fixes D166: the row of
`import d, * as ns` lists `default`, so repair did not know it for a namespace import and
did not resolve its file again. One test, seen failing. An index built before has no local
name on its rows; a row that lists no name is still resolved again, as before.

## A namespace another file exports, with a stored record (2026-10-10)

Decision taken (the user, 2026-10-10): the record asked for above is stored, in the
unreleased schema 1.4.0 with no bump.

**The record.** A column on the import row, `imports.exported_as`: a JSON array of the
names under which the file exports all of the row's module. Written by the extractor for
`import * as ns from './m'` followed by `export { ns }` or `export { ns as other }`, and
for `export * as ns from './m'`, which gets an import row though it binds nothing in the
file. A column and not a table, because the row already has what the record needs: the
file the specifier resolves to, kept current by repair, and the lifetime of its file.
Type-only forms record nothing (`export type { ns }`, `export { type ns }`, `export type
* as`, `import type * as`).

**The rule (MAST_SPEC §10.3.1, rule 12).** For `Owner.member` called on an imported name,
the file the import names is asked whether it exports all of a module as `Owner`. If it
does, `member` is resolved in that module as an import of it would be, and nothing else is
tried. The answer comes from `exported_as` alone. Only when the import names the file that
holds the row: a further `export *` or `export { ns } from` hop is not followed.

**Repair.** A change in module M is a change of name N in every file that exports M as N,
so that file joins the sources and N the changed names, to a fixpoint. The exported name is
part of the import row's signature, since `export { ns }` can sit outside every chunk.

**Measured** (`spikes/s13-exported-namespace-row/`, scorecard reference, final build):

| Corpus | Call pairs that agree, before | After | Wrong after |
|---|---|---|---|
| n8n, 80 projects | 52,982, and 4 the scorecard now counts | 53,122 | 0 |
| n8n `packages/core` | baseline of `26ee330` | +17 | 0 |
| n8n `packages/cli` | baseline of `26ee330` | +53 | 0 |
| shapes | 3 pairs `lacks` | 3 pairs `agree` | 0 |

136 pairs on n8n come from the rule (edges stored as `static_method`, 547 to 683); the
attempt above gave 123. The n8n index holds 628 import rows with the record, in 183
files, 137 of them the `export * as` form, none unresolved. The 80-project score was run
before and after the changes the review led to and is the same.

**Review.** A reviewer was asked to break it, with the list of what broke the first
attempt. All of those hold now (re-run by the reviewer: a private namespace import beside
a star that supplies the name, `export { other as dom }`, a namespace exported under
another name only, `export *` of a package, a typed receiver, the module created after
the index, `import d, * as ns`). Incremental equalled full in every sequence it ran, in
both file orders. What it found, each reproduced here or read in the code before anything was
changed:

- **A wrong edge the rule reaches but did not make (D167).** A default export in the file
  an import names was reached by its declared name though a star in that file supplies
  the name. Older than the rule; fixed in the same commit, with a shapes fixture.
- **Four forms the extractor misread**, each losing an edge and none adding one: a comment
  inside `export * /* c */ as ns`, a string name kept with its quotes, and `import type *
  as ns; export { ns }` recorded as a namespace. Fixed, each with a test seen failing.
  The fourth, `export * as ns from './m' with { ... }`, is not the rule's: the grammar
  (tree-sitter-typescript 0.23.2) parses no `export ... from` with import attributes, so
  `export * from './m' with { ... }` is lost the same way. Not fixed.
- **Repair does needless work when the module matches no file.** With `export * as data
  from './generated'` unresolved and 30 files importing `data`, a rename in an unrelated
  file re-resolved 31 files (`repair-fan-out.out.txt`); 0 with the module resolved. The
  clause that causes it is needed for a module created later that holds only `export *`
  (a test, seen failing without it). Left as it is: n8n has no unresolved row.
- **Parts no test held.** Six mutants survived the reviewer's run. Tests now kill the
  exported name in the import signature, the unresolved rows in repair, the `from` check,
  and the type-only import. One survivor was a stop for `ns.C.m()` that nothing can
  reach, since the extractor emits no such name; the stop is removed and the form pinned
  as not read. `findReExporters` reading the record is still held by no test; the
  reviewer could not make it matter and neither was it tried here.
- **The test dumps could not see the column.** `dumpGraph` in the test fixture and
  `eval-suite/replay-check.mjs` now carry it.

Reported and not reproduced here: on n8n, changing one name of a module exported whole
re-resolves a median of 2 more files, at most 60 (`packages/workflow/src/node-helpers.ts`),
by a replay of the loop over stored rows and not by an incremental run.

**Not done, not measured.**

- An index written by an earlier build of 1.4.0 has the column empty and is not rebuilt;
  each file is filled in when it is next extracted. No such build was released.
- What the rule costs an index run was not measured: the machine was too loaded for an
  A/B. One more indexed lookup per `Owner.member` call that reaches the import's file.
- `mast_dependencies` now lists the module of an `export * as`, with no names. The other
  re-export forms still have no import row.
- `exported_as` is also a field of `mast_rename_impact` output with another meaning (the
  name a barrel exports a symbol under). The column was not renamed.
- Not read: `new ns.C()`, `ns.C.m()`, a type written `ns.T`, a namespace reaching the
  importer through a further hop, `export default`, `export =`, `export import`,
  `export { type as ns }` of a namespace import called `type`.
- `.mjs` holders get no import rows and `.jsx` consumers no call edges, both before this
  rule (the reviewer's run), so the rule was not judged there. Not filed, not reproduced.

## `ns.C.m()` and a type written `ns.T`, measured (2026-10-10): spike only, nothing built

The two forms the namespace rules leave. Before any design, what the sites are
(`spikes/s14-namespace-members/members.mjs`, the compiler, sites and not pairs).

| | vscode `65f2c060`, 8,063 files | n8n `9d9e9bf9`, six projects, 5,936 files |
|---|---|---|
| `ns.a.f()` sites | 1,255 | 95 |
| of them: `a` a class, `f` a static method, in the corpus | 112 | 0 |
| of them: `a` a TypeScript `namespace`, `f` in the corpus | 359 | 0 |
| of them: `a` a constant holding an object literal | 317 | 0 |
| of them: nothing resolved (a package that is not installed) | 226 | 0 |
| `x.m()` where `x` is a parameter, local or `this.f` annotated `ns.T` | 1,161 | 68 |
| of them: callee in the corpus | 677 | 1 |
| of them: `T` a class, `m` a method, in the corpus | 278 | 1 |
| of them: `T` an interface, callee in the corpus | 387 | 0 |

The rest of n8n's sites have a callee outside the corpus. Directus, nest and this
repository had no such site in s10 and were not run again.

**The 6,678 type references are 677 calls.** s10 counted references to a type written
`ns.T`. What a rule would gain is the method calls on a receiver annotated so, and on
vscode those with a callee in the corpus are 677 sites.

**What mast stores today** (`fixture/`, `fixture.out.txt`, the build of `2dfc454`): a
function declared inside `export namespace X { ... }` has no symbol row, and neither has
a method of an interface. So of the sites above, an edge has something to point at for
the 112 static methods and the 278 methods of a class: 390 sites, on one corpus, of the
803,996 calls s10 read there. The 359 namespace functions and the 387 interface sites
need symbol rows that do not exist, for every way of reaching them and not only through
a namespace import. That is a larger change with its own measurement.

**Not decided.** Whether 390 sites on one corpus, and 1 on the second, is worth two more
extractor forms. By the rule this proposal has followed (a second corpus before a rule),
it is not yet. The larger gap this spike points at is the missing rows, which was not
sized: how many calls in each corpus go to a function in a TypeScript namespace or to a
method of an interface, by any route.

s10's table gives 1,087 for "`ns.a.f()` and deeper"; its own counts sum to 1,255 `ns.a.f()`
sites, 1,021 of them in the corpus, and 65 deeper. The 1,087 was not re-derived.


## Calls whose callee has no symbol row, counted by any route (2026-10-10): spike only

s14 ended on a gap it did not size. This sizes it
(`spikes/s15-callee-kinds/callee-kinds.mjs`): every call expression of a corpus, by the
declaration of the signature the compiler resolved for it. Sites, not pairs; no `new`, no
tagged template, no decorator. A call through an interface resolves to the member of the
interface, which is why it is counted as one.

**What mast stores** (`fixture/`, `fixture.out.txt`, the build of `336cc6a`, measured).
No symbol row for: a function or a constant inside a TypeScript `namespace`, nor the
namespace itself; a method of an interface; a property of an interface with a function
type; a method of a type literal; a class property holding an arrow function; a constant
holding an object literal, nor its members. A row for: a class method, an abstract method,
a function and a constant holding a function at the top of a file. A call on a receiver
typed as the interface stores no edge; the same call on a receiver typed as the class
stores one.

Share is of the calls whose callee is in the corpus (`summary.txt`).

| Callee | vscode `65f2c060` | n8n `9d9e9bf9`, six projects | nest `c3bc75c97` | this repository `336cc6a` | directus `bac54f5`, `api` |
|---|---|---|---|---|---|
| Call expressions | 739,870 | 374,434 | 7,623 | 19,897 | 59,447 |
| Callee in the corpus | 512,492 | 119,331 | 4,489 | 5,540 | 15,683 |
| No declaration at all | 107,357 | 1,433 | 1,631 | 0 | 38,814 |
| A method of an interface | 90,539 (17.7%) | 4,539 (3.8%) | 275 (6.1%) | 349 (6.3%) | 128 (0.8%) |
| distinct methods | 8,644 | 838 | 91 | 47 | 32 |
| A property of an interface with a function type | 1,016 (0.2%) | 2,192 (1.8%) | 23 (0.5%) | 50 (0.9%) | 4 (0.0%) |
| A member of a type literal | 1,072 (0.2%) | 2,025 (1.7%) | 51 (1.1%) | 38 (0.7%) | 199 (1.3%) |
| A function or constant in a TypeScript namespace | 7,028 (1.4%) | 0 | 0 | 0 | 0 |
| distinct functions | 745 | 0 | 0 | 0 | 0 |
| A member of an object literal | 1,540 (0.3%) | 2,144 (1.8%) | 4 (0.1%) | 3 (0.1%) | 93 (0.6%) |
| A class property holding a function | 32 | 16 | 0 | 0 | 0 |
| For scale: a class method | 223,230 (43.6%) | 49,178 (41.2%) | 2,140 (47.7%) | 173 (3.1%) | 5,852 (37.3%) |
| For scale: a function or constant at the top of a file | 131,074 (25.6%) | 46,035 (38.6%) | 1,363 (30.4%) | 4,159 (75.1%) | 7,804 (49.8%) |

**A method of an interface is the gap, on every corpus but directus.** It is between 3.8%
and 17.7% of the calls with a callee in the corpus on the four corpora whose types the
compiler could read. On vscode it is 90,539 sites, against the 390 of s14.

**A TypeScript namespace is vscode's alone**: 7,028 sites to 745 functions there, none on
the other four. 5,988 of them are written `N.f()` and 372 `a.N.f()`; s14 counted 359 of the second form
through a namespace import, with another script, and the two were not matched site by site.

**What an edge from an interface call could point at** was counted one way only: the
classes that name the interface in their own `implements` clause.

| Sites calling a method of an interface | vscode | n8n | nest | this repository | directus |
|---|---|---|---|---|---|
| no such class | 13,469 | 2,042 | 76 | 313 | 28 |
| one class | 38,136 | 613 | 100 | 35 | 4 |
| two or more | 38,934 | 1,884 | 99 | 1 | 96 |

So a row for the interface method gives every one of these sites a target, and "the one
implementing class" gives 42% of vscode's (38,136 of 90,539), 14% of n8n's and 10% of
this repository's. The count misses a class that implements through an interface that
extends this one, and an object literal annotated with the interface (vscode's
`win32: IPath` in `src/vs/base/common/path.ts` is one), so "no such class" is an upper
bound on the sites with no implementation.

**Limits.**

- Directus is a floor and not a measurement: its `tsconfig.json` extends a package that
  is not installed, and 38,814 of its 59,447 calls (65%) have no declaration. A fallback
  to NodeNext and `strict` (`--node-next`) moved the figure from 40,799 to 38,814, so the
  cause is the missing packages and not the options. `directus-config-not-read.json` is
  the run without the fallback.
- vscode and nest have no packages installed either: 107,357 (14.5%) and 1,631 (21.4%) of
  their calls have no declaration, and some of those have a callee in the corpus that the
  compiler could not reach.
- "Has a row" is not "has an edge". The two "for scale" rows are calls whose callee mast
  has a row for; what share of them has a stored edge is the scorecard's question. The
  scorecard's reference counts a call target only when mast has a symbol at that
  `path:name` (`eval-suite/GRAPH-SCORECARD.md`, Limits), so no figure in this section is
  inside any scorecard figure.
- The fixture has no case for a function nested in a function, a constant holding a
  function inside a function, a class expression, or a static class property. Those and
  the callees that are a type and not a declaration (a callback parameter, a call
  signature) are the "other kinds", 10% to 14% of each corpus; the per-kind counts are in
  each JSON.
- Interface members and classes are counted per program for the `implements` map, so on
  n8n a class in one project that implements an interface of another is counted only if
  the first project's program reads both.

**Not decided.** Nothing is built. What a caller of `store.get()` on `store: Store` should
be given is a design question with at least three answers (a row for the interface
method; an edge to the single implementing class; an edge to each), and none has a spike.

## A row for each method of an interface (2026-10-10): spike only, nothing built

The first of the three answers s15 left: a symbol row `Interface.method`, of kind
`method`, for each `method_signature` of an interface. The patch is 30 lines in the
extractor and none in the resolver (`spikes/s16-interface-method-rows/patch.diff`, on a
scratch copy of `8647855`): `resolveQualifiedNameScoped` already takes
`TypeName.methodName` and finds the row in the file the type is placed in, so the calls
the `parameter_type` and `field_type` rules record for a receiver typed as an interface
get a target. No other rule's edge count changed on any corpus (`index-*.out.txt`).

**Prior decisions.** None found: a search of `adr/`, `MAST_SPEC.md`, `FINDINGS.md`, `docs/`
and `GRAPH-SCORECARD.md` for interface members and method signatures has no hit outside
s14 and s15.

**What it stores** (one index run each, by the build of `8647855` and by the patched one).

| | vscode | n8n | nest | this repository | directus |
|---|---|---|---|---|---|
| Rows added | 11,669 | 1,255 | 194 | 51 | 169 |
| Chunks added | 11,669 | 1,255 | 194 | 51 | 169 |
| Call edges to one of them | 34,167 | 692 | 117 | 42 | 47 |
| `graph.db` grows by | 4.0% | 0.8% | 2.4% | 0.5% | 1.0% |
| Index wall time, before and after | 155 s, 168 s | 78 s, 77 s | 4 s, 4 s | 2 s, 2 s | 10 s, 9 s |

**Against the compiler** (the scorecard, with a method of a top-level interface keyed as a
class's is; the same scorecard over both indexes, so the base is the control).

| Call pairs | vscode, `src/tsconfig.json` | n8n, 80 projects | nest | this repository |
|---|---|---|---|---|
| agree, before | 143,969 | 53,122 | 3,675 | 977 |
| agree, after | 177,954 | 53,814 | 3,792 | 1,019 |
| newly agree | 33,985 | 692 | 117 | 42 |
| newly wrong | 180 | 0 | 0 | 0 |
| wrong before, gone | 13 | 0 | 0 | 0 |
| newly lacking (in scope now that the row exists, not reached) | 22,448 | 5,739 | 253 | 22 |
| share of the new pairs reached | 60.0% | 10.8% | 31.6% | 65.6% |

n8n's base is the 53,122 and 0 wrong of s13, reproduced.

**The 180 wrong edges are one shape: a receiver narrowed to a type that declares the
method again** (`analyse.mjs`, `vscode-analysis.out.txt`, `vscode-newly-wrong.txt`). 176
have a lacking pair of the same caller and method name, which is where the call goes; 142
of those are `ICodeEditor` narrowed to `IActiveCodeEditor`
(`if (this.editor.hasModel()) { this.editor.getModel() }`, where
`hasModel(): this is IActiveCodeEditor` and `IActiveCodeEditor extends ICodeEditor`
declares `getModel` again; read in `anchorSelect.ts:66`). The stored edge goes to the
method of the declared type, and the compiler's to the same method of the narrowed one.
Four have no such pair and were not explained. Whether an edge to the declared type's
member is wrong for a caller list is a judgment and not a measurement: the scorecard
counts it wrong, and the rule this proposal has kept is no edge over a wrong one. The same
shape exists for a class narrowed by `instanceof`; how many of the 47 wrong edges vscode
already had are that was not counted.

The 13 that are gone were all edges to a method of `AbstractExtHostExtensionService`.
Why the row removes them was not looked into.

**What is not reached.** On vscode the lacking pairs are calls on a name whose type is
not written (11,554 `ident.m()`), on an expression (5,655) and on a field (4,732). On n8n
2,537 of the 5,739 are `this.m()`: a function whose `this` parameter is typed as an
interface (`execute(this: IExecuteFunctions)`), which no rule reads. That is one form
worth more on n8n than everything this patch reaches there, and it was not tried.

**What the patch leaves undone, and would have to be designed.**

- A method on the interface's own line is skipped: its chunk would share the interface's
  chunk id. How many that is was not counted.
- An overload is stored once. A property with a function type (`put: (k) => void`) is not
  stored: 1,016 sites on vscode and 2,192 on n8n in s15.
- An interface merged with a class of the same name gives two rows of one key: 3 keys on
  vscode, and one `PARENT_OF` pair that agreed is now unjudged for it.
- No `PARENT_OF` edge from the interface to its method is written.
- Each method is a chunk whose text is also in the interface's chunk. What that does to
  `mast_search` ranking was not measured.
- `mast_callers` on a class's method does not list a caller that calls through the
  interface; that caller is on the interface's method. No tool joins the two.
- Incremental runs, edge repair and `mast_rename_impact` over the new rows were not run.
- The scorecard's own symbol reference was not widened, so the new rows show as `extra`
  and every comparison here exits 1 for that reason alone.

**Limits.** One index run per arm, so the wall times are not a comparison (vscode's 155 s
and 168 s were run one after the other on a machine doing other work). Directus was not
scored: the compiler reads too little of it (s15). vscode and nest have no packages
installed. The cards are not kept (vscode's is 11 MB compressed); the scripts and the
commands in `EVAL.md` write them again.

**Not decided.** Whether to build it, and if so whether an edge on a narrowed receiver is
acceptable.

## A row for each method of an interface, built (2026-10-10)

Decided after s16: an edge to the declared type's method on a narrowed receiver is
acceptable, and the rows are built before the `this:`-parameter form is tried.

**What is stored.** For each `method_signature` of a top-level interface: a `method`
chunk and symbol row `Interface.method`, a `PARENT_OF` edge from the interface, and a
signature for `mast_signature`. The interface's row lists its properties in
`symbols.fields`. No resolver rule was added: the `parameter_type` and `field_type`
rules and the inherited-member walk reach the rows as they reach a class's
(MAST_SPEC §10.1, §10.2, §10.3.1). What s16's patch left undone, and how each ended:

| Left undone by the spike | Built as |
|---|---|
| A method on the interface's own line was skipped | Stored. A one-line class's members already share the declaration's chunk id |
| An interface merged with a class gave two rows of one key | A method the class of that name declares, or an earlier declaration of the interface has, is stored once. vscode's keys with more than one row: 116, as before |
| No `PARENT_OF` edge | Written |
| Each method chunk repeated the interface's text; search not looked at | The method's chunk is the member and its comment, with no context lines. A method ranking below its interface is folded into the interface's hit; the interface is never dropped for a method |
| Incremental runs, repair, `mast_rename_impact` not run | Two incremental tests; the reviewer's eight edit sequences each equal to a full index (not kept: scratch fixtures); `mast_callers` and `mast_rename_impact` driven on a fixture by hand |
| The scorecard's symbol reference was not widened | Widened: methods and accessors of a top-level interface, one per name |
| A property with a function type is not stored | Unchanged: it is a field, and stops the inherited walk |

A getter or setter written in an interface (`get size(): number;`) is a
`method_signature` to tree-sitter and is stored, once for the pair. Found on n8n
`packages/cli`, where two such rows were `extra` until the scorecard's reference counted
them.

**Against the compiler** (`spikes/s17-interface-method-rows-built/`; one index run each by
the final build). The base is s16's: the same corpora indexed by the build of `8647855`.

| Call pairs | vscode, `src/tsconfig.json` | n8n, 80 projects | nest | this repository | n8n `packages/cli` | n8n `packages/core` |
|---|---|---|---|---|---|---|
| newly agree | 33,989 | 692 | 117 | not comparable | 111 | 29 |
| newly wrong | 176 | 0 | 0 | 0 | 0 | 0 |
| wrong before, gone | 13 | 0 | 0 | 0 | 0 | 0 |
| newly lacking | 22,446 | 5,739 | 253 | 22 | 265 | 50 |
| agree, after | 177,958 | 53,814 | 3,792 | 1,033 | 20,979 | 1,000 |

This repository's baseline was older than the s14 and s15 fixtures, which are in its
tsconfig, so its 68 newly agreeing pairs are not all interface methods and no figure is
given. Symbols, `is_exported` and `PARENT_OF` agree in full on the four baselines. On
vscode three method rows are `extra`: they are in
`extensions/copilot/.../serverPlugin/src/common/typescripts.ts`, whose interfaces were
already `extra` in the base card.

**The 176 wrong edges on vscode** all have a lacking pair of the same caller and method
name (`vscode-analysis.out.txt`), which is where the compiler has the call. 142 are
`ICodeEditor` where the compiler has `IActiveCodeEditor`, and 22 `INotebookEditor` where
it has `IActiveNotebookEditor` or its delegate: the narrowed receiver of s16. The other
12 are an interface where the compiler has a class or another interface
(`IAction.run`, the compiler has `MenuItemAction.run`, 5); their sources were not read.
The spike had 180; why four are gone was not looked into, and neither were the 13 that
were wrong before.

**Found by the review before commit** (an adversarial pass given the diff and the built
CLI; each reproduced before it was acted on).

- A property in a second declaration of the receiver's type did not stop the inherited
  walk. Older than this change for a class merged with an interface: D168, fixed.
- A type parameter or a nested declaration with a top-level type's name is taken for
  it. Older than this change for a class: D169, open. Not counted on a real corpus.
- With context lines, a one-line method chunk held its neighbours, and a search for a
  property returned three methods and dropped the interface. Fixed as in the table.
- A method of a class folded under an interface of the class's name in a search. Fixed:
  the method's lines must be inside the interface's.
- The scorecard threw on an interface called `toString`. Fixed.
- An interface sharing its name with a constant holding a class expression takes the
  calls on that class's instances. Left, and written in MAST_SPEC §10.3.1: the edge is
  wrong only when the class's instances are not of the interface's type.
- An interface's method is not stored when a class of its name has a *static* member of
  that name, so that call has no edge. Left: a missed edge, not a wrong one.
- A quoted member name (`'a-b'(): void`) is keyed with its quotes by mast and without by
  the scorecard, for a class as for an interface. Left.

**An index already built.** Schema 1.4.0 has been in no release, and an index of 1.3.0
(v0.4.1) is rebuilt. An index written by an earlier build of this branch gets the rows
file by file as files change, or at once with a full index.

**Not measured.** Index time (one run per corpus, on a machine doing other work: vscode
194 s here, 168 s in s16). What the extra chunks do to `mast_search` ranking on a real
corpus: the folding and the chunk text were tested on fixtures only. `mast serve`'s
watcher over the new rows. Directus was not scored (s15).

**Next, not started.** A function whose `this` parameter is typed as an interface
(`execute(this: IExecuteFunctions)`): 2,537 of n8n's lacking pairs in s16.

## A `this` parameter (2026-10-10): built

The form s16 left: `execute(this: IExecuteFunctions)`, where `this.m()` is a call on a
receiver of the parameter's type. 2,539 of n8n's lacking pairs were `this.m()` to another
file after the interface rows (`s17-interface-method-rows-built/n8n-80.json`).

**Prior decisions.** None: a search of `adr/`, `MAST_SPEC.md`, `FINDINGS.md` and the
ledger for a `this` parameter has no hit outside s16 and s17.

**What changed.** `collectParamBindings` reads a parameter named `this` as it reads any
annotated parameter, so `this` is bound to the type's name with `parameter_type`. In a
method, the class's own `this` and `this.field` bindings are dropped for that scope
(MAST_SPEC §10.3.1). No spike apart from the build: the change is a dozen lines in the extractor, and
the measurement below is the one a spike would have made.

**Against the compiler** (`spikes/s18-this-parameter/`; the base is s17's cards).

| Call pairs | n8n, 80 projects | vscode | nest | this repository |
|---|---|---|---|---|
| newly agree | 606 | 2 | 0 | 2 |
| newly wrong | 0 | 0 | 0 | 0 |
| wrong before, gone | 0 | 6 | 0 | 0 |
| agreed before, not now | 0 | 0 | 0 | 0 |
| agree, after | 54,420 | 177,960 | 3,792 | 1,035 |

On n8n `this.m()` to another file went from 1,188 agreeing and 2,539 lacking to 1,794
and 1,933. Why the other 1,933 are not reached was not looked into; a method the
parameter's type inherits from one of two parents is one cause the walk has by design.
This repository's two are calls in the new shapes fixture, which its tsconfig reads.

**A defect the tests found, D170.** A method with a `this` parameter had its calls on
`this` stored to the class it is written in. The six wrong edges gone from vscode are
that: statics of `DomWidget` and `ConvenientObservable.flatten`.

**The first cut lost 32 right edges, and the corpus caught it.** It dropped the class's
bindings for a `this` parameter of any type. typeorm's statics in n8n are written
`static count<T>(this: { new (): T } & typeof BaseEntity)`, where the receiver is the
class: `this.m()` in the same file went from 8,997 agreeing to 8,965
(`n8n-80-first-cut.json`), though the union's total rose and the `packages/cli` and
`packages/core` comparisons passed. A type written with `typeof` the class now leaves
`this` as the class. The union total alone would not have shown it: it was read by call
form.

**Not done.** A `this` parameter typed `this: typeof Other` or with a type that has no
one name binds nothing, so those calls have no edge. A nested function with its own
`this` parameter is not read. The review this paragraph first said had not been run is
the next section; the table above is as committed in `09cbdd5` and its numbers for n8n,
vscode and nest still hold after the review's changes.

## A `this` parameter, reviewed (2026-10-10)

An adversarial review pass was run on `09cbdd5` after it was committed, so what follows
is a correction, not a check. Each finding was reproduced before it was acted on.

**What the review found.**

| | Finding | Outcome |
|---|---|---|
| F1 | A parameter whose default value is `this` (`again(self = this)`) was taken for a `this` parameter: the first `this` node under the parameter was read, and the default is one | Fixed. The parameter's pattern is read, not its first `this` child. Test and fixture case `Node.again` |
| F2 | The class was dropped as the receiver for every annotation except `typeof` the class, so `this: this`, `this: Foo`, `Readonly<Foo>`, `Foo & {…}`, `<T extends typeof Foo>(this: T)` and `typeof` the class above lost a right edge. None of n8n's, vscode's or nest's pairs was one of these, which is why the corpus did not show it | Fixed, by the rule below. Test and fixture case `Node.same` |
| F3 | An annotation that mentions the class without being it (`InstanceType<typeof Model>` in a static, `typeof Model` in an instance method, `Holder<typeof Model>`) leaves `this` as the class on the scope's side | Open, D171. Reproduced on a small scratch fixture, indexed and scored: reference 6, mast 3, agree 0, wrong 3. No pair of this form is in any corpus card |
| T | The test "drops the class's field bindings" used a field with no type annotation, which binds nothing, so it passed with the drop removed. The ledger said both tests had been seen failing | The field is annotated, the test was seen failing with the drop removed, and D170's row is corrected |
| D | `MAST_SPEC.md` described the exception as wider than the code; the claims for nest and vscode had no file kept | Spec paragraph rewritten; `nest-analysis.out.txt` and `vscode-wrong-gone.txt` kept |

**The rule now.** The class stops being the receiver only when the annotation's words
mention none of `this`, the class's name and the name of the class above it. When the
annotation is exactly one of the method's own type parameters, that parameter's
constraint is read with it. It is a rule over words, not types, and it errs toward
keeping the class: D171 is what that costs.

**A second cut that was wrong, and vscode caught it.** The constraint of every type
parameter of the method was read at first. `DomWidget`'s statics are written
`static createAppend<TArgs extends unknown[], T extends DomWidget>(this: DomWidgetCtor<TArgs, T>, …)`: the class's name
is in a type parameter the annotation only uses, so four of the six wrong edges came
back (two gone, not six). Only the type parameter that is the annotation is read now. A
test pins it, and the six that are gone are listed in `vscode-wrong-gone.txt`.

**Against the compiler, after the review** (same script, same corpora; the base is the
baselines of `09cbdd5` for the four comparisons, and s17's cards for the rest).

| | n8n, 80 projects | vscode | nest | this repository | shapes fixture |
|---|---|---|---|---|---|
| agree | 54,420 | 177,960 | 3,792 | 1,040 | +2 |
| wrong | 0 | 204 | 0 | 0 | 0 |
| agreed in s17, not now | 0 | 0 | 0 | not counted | not counted |
| wrong in s17, gone | 0 | 6 | 0 | 0 | 0 |

All measured. n8n's `this.m()` to another file is 1,794 agreeing and 1,933 lacking, and
in the same file 8,997 and 2, as before the review. This repository's five more than
`09cbdd5` are calls of the two helpers the fix added to the extractor; the fixture's two
are `Node.same` and `Node.again`. The four `compare` runs pass.

**Not checked.** F2's forms are pinned by tests and one fixture case, not by a corpus:
no corpus has a pair that moved. Why 1,933 pairs on n8n still lack was not looked into.
The review's own completeness was not tested by a second pass.

## A type name read where it is written, and a `this` parameter read as a type (2026-10-10): D169, D171, D172

Two open defects, and a third the review of their fix found. All three are the
resolver reading a name without asking where it is written.

**Prior decisions.** "Better no edge than a wrong one" and the heuristic resolver as the
default stand. The scope walk for value names (`localDeclarations`,
`visibleDeclaration`; D101, D123, D163) is the precedent: this is the same question
asked of a type name. Nothing in `adr/`, `MAST_SPEC.md` or `FINDINGS.md` decides how a
type annotation's name is scoped.

**No spike apart from the build.** Both rows were already reproduced with a scored
fixture when they were filed, and neither form is in a corpus card, so there was no
yield to count first. The measurement below is the one a spike would have made.

**What changed.**

- *D169.* The name a parameter or a field is annotated with names nothing, and the
  call has no edge, when it is a type parameter in reach of the annotation or a class,
  interface, alias or enum declared in a block around it.
- *D171.* The type of a `this` parameter is read by its shape for a class and a side,
  and `this` is left as the method's own class only when the type names that class on
  the method's own side. Any other class takes its place (MAST_SPEC §10.3.1 has the
  forms).
- *D172.* `this.field.m()` is read on the side `this` is. A class with a field of one
  name on both sides had the first read for both.

**Two review passes, before the commit.** Each finding was reproduced as a failing
test before it was acted on; the compiler's side of each was recomputed with
`tsc-view.mjs`.

| Pass | Finding | Kind | Outcome |
|---|---|---|---|
| 1 | `typeof Model` beside a parameter called `Model` read as the class | new wrong edge | fixed |
| 1 | A file's own `type Partial<T>` read as the library's | new wrong edge | fixed |
| 1 | `Mixin & Model` read as `Model`; the compiler reads a method both declare from the first | wrong edge, older | fixed: first member that names a class |
| 1 | A field declared on both sides read by the first | wrong edge, older | D172, fixed |
| 1 | `Readonly<this>`, `this & {…}`, `T extends this` | 3 right edges lost | fixed |
| 1 | `Pick`, `Omit`, `X \| undefined`, a type parameter constrained to them | 5 right edges lost | fixed |
| 1 | `Model \| Sub` | right edge lost | kept lost: a union of two is no one class |
| 1 | A comment in the annotation | right edge lost | fixed |
| 1 | A class's or a method's type parameter read as in reach of its decorator | 2 right edges lost | fixed |
| 2 | `static x = this.repo.a()`: the initializer read as an instance's | 2 right edges lost by the D172 fix | fixed, and the older mirror of it (an instance field read in a static initializer) with it |
| 2 | `Record<string, unknown> & Model` read as a `Record` | right edge lost | fixed |
| 2 | `Mixin & Model` calling a method only `Model` declares | right edges lost | kept lost: which member declares a method is not known where the edge is written |
| 2 | A wrapper's name in a module's path, or a function of the name, read as a declaration of it | right edges lost | fixed |
| 2 | `declare class Readonly`, `import Readonly = a.B` not seen as declarations | wrong edge, older | fixed |
| 2 | `Pick`/`Omit` store an edge to a member the type removed | not compiling code | left |

The namespace exemption the first cut had in the block walk was removed: nothing inside
a namespace is read (pass 2, part D), so it could not be reached, and with it gone a
name declared in a namespace would get no edge if namespaces are ever read.

**Against the compiler** (`spikes/s19-type-names-and-this-sides/`; the base is the
baselines and cards of `453a042`). All measured, with the final build.

| | n8n, 80 projects | vscode | nest | shapes fixture |
|---|---|---|---|---|
| call pairs that changed bucket | 0 | 0 | 0 | 19 newly agree, 1 newly lacks |
| agree | 54,420 | not recounted | not recounted | 105 |
| wrong | 0 | not recounted | not recounted | 1, as before |

No call pair moved on any corpus, with the first cut or the final build: none of the
three defects, and none of what the first cut lost, is in n8n, nest or vscode. The
evidence that the fix is right is the fixture and the tests, not a corpus. On the
fixture, before the fix and with the fixture's first version, the new files had 4
wrong pairs and 6 lacking (`shapes-before-the-fix-compare.out.txt`); after, every
new pair agrees except one the reference counts twice (`Shapes.mixed`, typed
`Mixin & Shapes`, has a pair to each member's method and the edge goes to the first).
The four `compare` runs pass. This repository's card gains 27 call pairs, the calls of
the helpers the fix added.

**Tests.** `type-name-scope-edges.test.ts` (5; three fail without the fix, two are
controls) and `this-parameter-edges.test.ts` (18). Of 31 mutations of the new branches
(`mutations.py`), 30 fail a test; the survivor reads `typeof a.B` as a name no symbol
has, which stores no edge either way.

**Not done, not checked.**

- No third review pass was run on the fixes for the second.
- `typeNamesOf`, which feeds `mast_signature`'s type context, reads an annotation's
  name with no scope question. Inferred from the code by the first reviewer; not run.
- A wrapper redefined by another file's `declare global` is read as the library's.
- Standard decorators without `experimentalDecorators`, JSDoc `@this` in a `.js`
  file, and `.tsx` were not run.
- vscode's 12 unexplained wrong pairs are untouched: no pair moved there.


## Why each lacking pair is lacking, measured (2026-10-10): spike only

P3 was held "until P1 and P2 are done and the remaining gap is measured again". This is
that measurement. `spikes/s20-what-still-lacks/why-lacking.mjs` finds again each of the
12,313 call pairs the 80-project union of `d7fe019` lacks on n8n, and records for its first
call site what the receiver is and whether a resolver that follows only what is **declared**
would reach the compiler's own target.

**Cross-check (measured, and recomputed by me from the per-pair records).** 12,313 pairs
classified, 12,313 distinct, none not found again, and the count per "written as" row equals
`s19-type-names-and-this-sides/n8n-80.json` in all 13 rows.

**The split.** Distinct call pairs, each classified by its first call site.

| Written as | Pairs | Declared | Declared, plus a type read off a call's argument | Needs inference | Declarations lead elsewhere |
|---|---|---|---|---|---|
| `expr.m()` | 4,359 | 2,729 | 540 | 1,070 | 20 |
| `ident.m()` | 3,915 | 2,513 | 257 | 1,135 | 10 |
| `this.m()` | 1,935 | 1,933 | 0 | 0 | 2 |
| `this.field.m()` | 1,716 | 1,563 | 132 | 21 | 0 |
| `f()` | 369 | 345 | 0 | 24 | 0 |
| `new X()` | 19 | 16 | 0 | 3 | 0 |
| All | 12,313 | 9,099 | 929 | 2,253 | 32 |

"Declared" is an **upper bound**, not a forecast. The simulated resolver follows annotations
of fields (inherited too), parameters and variables, declared return types, `new X()`,
`extends`, type aliases, and unions and intersections member by member; it asks the compiler
which declaration a name binds to and never for a type. Several of those steps the resolver
does not take today, and its name binding is by import rows, not by the compiler. The third
column is nearly all `Container.get(X)`.

**What the largest groups are** (pairs):

| Group | Pairs |
|---|---|
| `this.m()` where `this` is a `this` parameter: of a top-level function or a class's method, typed by a union (718), a type alias (761) or an interface (169); of a method of an object literal (273); of a nested function (11); of a function expression (1) | 1,933 |
| `this.helpers.x()` on such a `this` parameter: a member of a member of its type | 995 |
| `ident.m()`, a local constant with no annotation, set from a call with a declared return type | 752 |
| `ident.m()`, an imported constant (`Container = new ContainerClass()`, `i18n`) | 706 |
| `ident.m()`, a local constant with no annotation: needs inference | 578 |
| `ident.m()` and `f()`, a destructured binding | 515 + 171 |
| `ident.m()`, an annotated parameter whose type is an alias, a union, or an interface extending an alias | 406 |
| `ident.m()`, a parameter with no annotation (386 of them a callback's): needs inference | 406 |
| `this.field.m()`, own field with no annotation (250 of them `= new X()`) | 285 |
| `this.field.m()`, own annotated field, mostly `X \| null` or `X \| undefined` | 134 |
| `this.field.m()`, inherited field (118 annotated, 82 not, 11 parameter properties) | 211 |
| `this.field.m()`, a constructor parameter property with `readonly` only (25) or a type that is not a plain name (37) | 62 |
| `expr.m()`, declared: a chain through fields and declared return types | 2,729 |
| `expr.m()`, needs inference: `ReturnType<typeof f>` of a function with an inferred return type | 496 |

Where the call sits explains 181 pairs by itself: 99 in a class's `extends` clause, 34 in a
decorator, 20 in the initializer of a top-level constant that is not a function, 18 where
tree-sitter-typescript 0.23.2 reads `!f<T>(x)` or `f<typeof import('x')>(q)` differently
from the compiler, 10 in a class that is not top-level.

**Confidence.** The counts and the cross-check are measured. That a given group is lacking
*because* the resolver does not take a given step is read from
`src/ast/extractors/typescript.ts` by the spike's author and was run on no fixture; each is
to be reproduced as a failing test before anything is built on it. I opened two sampled
pairs from each of the twelve largest groups and found none misfiled; the spike's author
opened three from each of the 26 largest. Smaller groups were not opened. A pair is
classified by its first site only. Only n8n was run. The 32 pairs where the declarations
lead to another target than the compiler's were not read one by one.

**What it says about the order.** 2,253 pairs (18% of the gap) need a compiler whatever is
built; P3 stays the only route to them. Of the rest, the two `this`-parameter groups are
2,928 pairs behind one question (what a `this` parameter's type alias or union is made of),
and four small groups (a field set from `new X()`, a field typed `X | null`, a `readonly`
parameter property, an inherited field) are about 690 pairs, each a local rule. Those go
first, smallest rule first, each with its own tests and corpus run.

## What a field or a parameter holds, read from more than one plain name (2026-10-10): built

The first of the small groups of s20. Each claim the spike read off the extractor was
first reproduced as a failing test (`field-binding-edges.test.ts`): four of its six tests
failed for a missing edge, two are controls.

**The change**, all in `src/ast/extractors/typescript.ts`:

- An annotation is read by `classSideOf`, as a `this` parameter's type already was, and
  binds when it is an instance of one class: `X | null`, `X | undefined`, `(X)`,
  `Readonly<X>`, a type parameter constrained to `X`. `typeof X` and a union of two bind
  nothing.
- A field with no annotation that is set from `new X()` is an `X`.
- A constructor parameter is a field when marked `readonly` or `override` only, and a
  parameter property is also a parameter of the constructor under its bare name.

**Measured** (`spikes/s21-field-bindings/`), against the cards of `d7fe019`:

| Corpus | Call pairs newly agreeing | Newly wrong | Newly unjudged |
|---|---|---|---|
| n8n, 80 projects | 323 (agree 54,420 to 54,743; lacks 12,313 to 11,990) | 0 | 0 |
| nest | 140 | 0 | 0 |
| vscode | 6,460 (agree 177,960 to 184,420) | 12 | 7 |
| shapes fixture, new package `field-binding` | 16 of its 20 pairs; 4 lack by design | 0 | 0 |
| this repository | 1 (and 9 new pairs, 5 gone, from the changed source) | 0 | 0 |

The four `compare` runs against the baselines pass. On n8n the gain is 284 pairs written
`this.field.m()` and 39 written `ident.m()`; s20 put the groups this reaches at about 450,
and its count was by first call site, so the two are not the same measure.

The 12 wrong pairs on vscode are one case: the receiver is declared `ICodeEditor |
undefined` (or `| null`) and a guard narrows it before the call, so the compiler has the
narrower type's method (`IActiveCodeEditor.getModel`, 9 of the 12). That is the edge to the
declared type's method on a narrowed receiver, accepted earlier; each has a lacking pair of
the same caller and method name. I read the list and opened one site; the other 11 are
classed by the analysis script's pairing, not by reading. The 7 unjudged are calls
between two classes declared in a namespace in one file, which the reference does not read.

**A defect caught on the way, not shipped.** Reading a parameter's type asked which
parameters the functions around it have, which read their types again: a stack overflow on
`f(c: typeof X)`, which the indexer reports as a parse warning and then stores nothing for
the file. This repository's own call oracle test caught it; it is pinned by a `typeof`
parameter in the new tests. `isParameterAround` now reads names only.

**Not done, not checked.** No adversarial review pass was run on this change. Index time
was not measured. `typeof X` on a field or parameter still binds nothing.

## A receiver typed with a type alias, and a row with several parents (2026-10-10): built, D174

The second of the groups of s20: `this.m()` through a `this` parameter typed with an alias
(761 pairs there) or with an interface that inherits the method through two parents.

**What the compiler does**, measured with `spikes/s22-alias-receivers/tsc-view.mjs` before
anything was built: for `interface X extends A, B` where both declare `m`, the declaration
of `x.m` is `A`'s, the first written. For an alias `A & B` the property has a declaration in
each part, and the scorecard reference has a pair to each. A mapped type or an object type
among the parts declares the members it names.

**The change.**

- A type alias stores a `MADE_OF` edge to each type it names, in order (`aliasPartsOf` in
  `src/ast/extractors/typescript.ts`). The names its object types declare go on its row as
  fields, and `*` is listed with them when a part could not be read (a union, a mapped
  type, `Pick`, `Omit`, a type parameter, anything that is not a name).
- The walk for a member the receiver's row does not declare (`memberAbove` in
  `src/graph/populate.ts`) follows `EXTENDS` and `MADE_OF`, parents in the order written,
  depth first. Before, a row with two stored parents stopped it.
- A parent with no row is stored as an `UNPLACED_PARENT` edge from the row to itself, in
  that parent's place, and the walk ends there. That is the fix of **D174**: with the first
  of two parents outside the index, the old walk counted one stored edge and read the
  second parent as the only one.
- An incremental run reads `MADE_OF` with `EXTENDS` when it decides which callers to
  resolve again.

**Measured** (`spikes/s22-alias-receivers/`), against the cards of `ae60932`:

| Corpus | Call pairs newly agreeing | Newly wrong | Agreeing pairs lost |
|---|---|---|---|
| n8n, 80 projects | 1,052 (agree 54,743 to 55,795; lacks 11,990 to 10,938) | 0 | 0 |
| nest | 0 (agree 3,932, lacks 471, as before) | 0 | 0 |
| vscode | 608 (agree 184,420 to 185,028; lacks 51,680 to 51,072) | 2 (216 to 218) | 0 |
| shapes fixture, new package `alias-receiver` | 15 of its 27 pairs; 12 lack by design | 0 | 0 |
| this repository | 21 new pairs from the changed source, 1 gone with the line that made it | 0 | 0 |

The four `compare` runs against the baselines pass, and the `EXTENDS` line item is
unchanged on every corpus (vscode 8,124 agree, 2 wrong, 27 lacking, before and after): the
scorecard does not read `MADE_OF` or `UNPLACED_PARENT`. On n8n the gain is 904 pairs
written `this.m()` in another file (1,794 to 2,698 agreeing, 1,029 still lacking), 136
written `ident.m()` and 12 written `this.field.m()`. The index holds 534 `MADE_OF` and 799
`UNPLACED_PARENT` edges on n8n, and 491 and 1,072 on vscode.

The 2 wrong pairs on vscode I read at the call site. Both are a receiver declared with an
interface and narrowed by `instanceof` to a class before the call
(`PieceTreeTextBuffer.equals`: `other: ITextBuffer`, then `other.getEOL()`), where the
interface inherits the method through the first of two parents. That is the edge to the
declared type's method on a narrowed receiver, accepted earlier; it is new here because
an interface with two parents was not walked before.

**Reviewed before the commit, and wrong twice.** An adversarial pass, briefed to construct
cases and to ask the compiler, found two families of wrong edge in the first form of the
change. I reproduced both as failing tests before changing anything
(`spikes/s22-alias-receivers/review/` holds its cases and its compiler probe).

1. *The D174 fix covered one arm.* It marked the parents written after an unplaced one, so
   a row whose only parent was unplaced carried nothing, and a walk that came to it from
   below went on to the next sibling: `interface B extends Outside {}; interface A extends
   B, Third {}` stored `a -> Third.getNode`, where the compiler has `Outside.getNode`. The
   same through a class that extends a package's class, `extends mixin(Base)`, `ns.T` and
   `Pick<…>`. Seven cases, all stored a wrong or unsupported edge. The marker is now on
   the row itself.
2. *A value and an alias of one name.* `const Foo = {…}; type Foo = Real;` and then
   `Foo.create()` stored `-> Real.create`; a class that `extends` such a name had
   `this.run()` and `super.run()` stored to the alias's first part. Five wrong edges in the
   case. An alias is now read only for a receiver declared with it, never for a static
   call, `super`, or from a class's `extends`.

Neither reached n8n: the union before the review fix (`n8n-80-before-review.json`) has the
same 55,795 agreeing and 0 wrong. So the corpora did not show either defect, and the
review did. Neither shipped, so neither has a ledger row; D174's row records the missed arm.

The review also ran, with no difference between an incremental run and a full index:
the first parent's file added later and deleted again, a parent moved behind a barrel,
parent order swapped, a parent turned into an alias with an unread part and back. I added
one of these as a test (`alias-receiver-edges.test.ts`, 'reads the first parent first when
its file is added in an incremental run').

**Known to lack, by design.** The second declarer of a member two parts of an intersection
declare (the reference has both; mast stores the first). A union behind an alias. A member
an object type of the alias declares, which has no row. A member past `Pick`, `Omit`, a
mapped type or a type parameter.

**Not checked.** The watcher path of `mast serve` and the checker-resolver pass were not
exercised with the new edge types beyond the suite. Rowid order as written order rests on
one file's parent edges being inserted in one pass; a file with more parent edges than one
insert batch was not tried. Overloads in an object-type part. Index time is one run each:
the `edges` phase on n8n was 16.9 s at `ae60932` and 11.3 s here, which says only that it
is not visibly slower.

## A receiver declared with a union, measured (2026-10-10): spike only

The question was whether a call on `A | B` should store an edge to each member's method,
with a column saying the edge is one of N. `spikes/s23-union-receivers/union-receivers.mjs`
counts, over n8n's 80 projects, every call `recv.m()` whose receiver is declared (a `this`
parameter, a parameter, a field or a variable with an annotation) with a union of two or
more object types once `null` and `undefined` are taken out. The questions are in the
script's header and were written before the run.

**Measured, n8n** (`n8n.json`; per-site records in `n8n-sites.jsonl.gz`):

| | Sites |
|---|---|
| Receiver declared with a union of two or more object types | 1,451 (840 a `this` parameter, 478 a parameter, 133 a field, property or variable) |
| … written as an inline union / behind a name | 1,210 / 231 (10 other) |
| Every member declares the method in a row the index holds | 805 |
| … and all members lead to ONE declaration | 791 |
| … and the members lead to two or three declarations | 14 (4 with two, 10 with three) |
| The compiler names the same set at the call | 805 of 805; none narrowed |

So the case the question was about, several targets for one call, is 14 sites on n8n, all
on one alias (`N8nOutputParser`, three classes with their own `parse` and `getSchema`). The
other 791 are unions whose members inherit the method from one interface
(`IExecuteFunctions | ILoadOptionsFunctions` and its like: 190 sites for that annotation
alone), and for those one edge is the whole answer and needs no marker.

Of the union's 10,938 lacking pairs, the one-declaration sites match 618 and the 14
several-target sites 23 more. A match is by the caller's file and the target, not the
scorecard's caller key, so read these as close counts and not exact ones.

The 646 sites that do not qualify: 557 have a member that declares the method where there
is no method row, 89 a member without the property. 347 of the 557 are `getNodeParameter`,
which `IExecuteFunctions` takes from an object type in a namespace
(`ExecuteFunctions.GetNodeParameterFn`), and which each of the other interfaces declares
for itself. Those need both a row for an object type's method and several targets. They
match 348 lacking pairs that no qualifying site matches.

**What this says, and its limits.** One edge where every member of the union leads to the
same declaration reaches about 618 pairs with no change to the schema. Several edges per
call would add about 23 on this corpus. This is one corpus; vscode and nest were not
measured. The declared type was read with the checker, so 805 is an upper bound on what a
reader of the annotation's syntax reaches: an inline union of plain names (697 of the 805)
is within reach of what s22 built, a union behind a name (108) needs the alias read as a
union. Whether a guard narrows the receiver was answered only for the 805: it never did.

### The same count on vscode: the opposite picture

Run the same day with `--single` on the graph and card of `ddd2a7f` (`vscode.json`,
`vscode-sites.jsonl.gz`). The n8n run was repeated after the script gained that mode and
gave the same numbers.

| | n8n | vscode |
|---|---|---|
| Sites with a receiver declared with a union of object types | 1,451 | 802 |
| Every member declares the method in an indexed row | 805 | 423 |
| … all members lead to one declaration | 791 | 65 |
| … the members lead to several | 14 | 358 (223 with two, 54 with three, 37 with sixteen) |
| Edges, one per declaration per site | 829 | 1,475 |
| The compiler names the same set at the call | 805 | 359 |
| The compiler names fewer: the receiver was narrowed | 0 | 59 sites, 85 edges it does not name |
| Lacking pairs matched by one-declaration sites | 618 | 87 |
| Lacking pairs matched only by several-declaration sites | 23 | 1,349 |

On vscode a union is mostly of classes or interfaces that each declare the method
(`CodeEditorWidget | DiffEditorWidget`, `CustomTask | ContributedTask`), and the 37 sites
with sixteen targets are one alias, `ContextKeyExpression`. There the one-declaration rule
reaches 87 pairs and several edges per call about 1,349 more, of 51,072 lacking.

The 59 narrowed sites are a guard between the declaration and the call
(`if (a instanceof X) a.m()`), so an edge to each member would include 85 the compiler does
not name there, and the scorecard would count them wrong. They are edges to a method of
the declared type on a narrowed receiver, the class already accepted for a single type;
with a union it is 85 edges at once and not one. 5 more sites differ from the compiler in
some other way and were not read.

**What the two together say.** The first corpus alone said several edges per call were not
worth a column. The second says they are most of the gain where unions are of classes. The
one-declaration rule is still the cheap first step and is safe on both (every such site
agrees with the compiler on both corpora, 791 and 65). Several edges per call with a
marker is a real second step, and it needs the narrowing question answered first.

### Can a narrowing guard be seen in the syntax? (2026-10-10, spike only)

`spikes/s23-union-receivers/narrowing.mjs` takes the several-declaration sites above and,
with the parser alone, looks in the function the call is in, before the call, for a guard on
the receiver as written. Rules A, B, C and D were written before the first run; B2 and C2
were added after it, when B turned out to refuse 116 sites for a plain `if (x)`.

On vscode there are 294 sites where the compiler names every member's declaration (1,224
edges) and 59 where it names fewer (176 edges: 91 it names, 85 it does not).

| Rule: no edges for the call when, before it, the receiver… | Narrowed sites caught | Unnamed edges left | Good sites refused | Good edges lost |
|---|---|---|---|---|
| (no rule: store every member's edge) | 0 of 59 | 85 | 0 | 0 |
| A: is in `instanceof`, `typeof` or `in` | 17 | 65 | 7 | 14 |
| B2: A, or is read in a condition, a plain test for being there not counted | 47 | 12 | 78 | 248 |
| C2: B2, or is assigned to | 59 | 0 | 90 | 273 |
| C: any mention in a condition, or assigned to | 59 | 0 | 126 | 598 |
| D: any mention at all | 59 | 0 | 161 | 699 |

With C2, 951 of the 1,224 edges the compiler agrees with are stored and none of the 85 it
does not name. With no rule, all 1,224 and 91 more at the narrowed sites, and the 85. On
n8n there is no narrowed site; C2 refuses 4 of its 14 several-declaration sites.

C2 is the rule to build with when several edges per call are built: nothing wrong on the
one corpus that has the case, for about a fifth of the edges. Its limit is plain: it was
shaped on these 59 sites, so "59 of 59" is a fit and not a test. A guard that reaches the
receiver through another name (`const y = x; if (y instanceof A)`), or in a function that
calls this one, is not seen by any of the rules. The one-declaration rule needs none of
this: a guard cannot change which declaration the call goes to when there is only one.

## A receiver declared with a union, one declaration (2026-10-10): built, D175, D176

Step 1 of the two that s23 set out: the edge that needs no new column. Several edges for
one call, and the guard rule C2 with them, are not built.

**The change.**

- A receiver declared with a union of two or more names (`this: Exec | Load`, a parameter,
  a field) has one call record for each name, each carrying the union (`oneOf` on the
  record, not stored). The writer stores the edge when every record of the group is placed,
  and all on one row (`isSplitUnion` in `src/graph/populate.ts`).
- `type Ctx = Exec | Load` stores a `ONE_OF` edge to each member, when every member is one
  name; `null` and `undefined` are left out. The walk (`memberAbove`) takes the members of
  such a row together and ends with no edge unless all lead to one row.
- No schema column. `ONE_OF` is a new edge type in the unreleased 1.4.0.

**Measured** (`spikes/s24-union-one-declaration/`), against the cards of `ddd2a7f`:

| Corpus | Call pairs newly agreeing | Newly wrong | Agreeing pairs lost |
|---|---|---|---|
| n8n, 80 projects | 608 (55,795 → 56,403; lacks 10,938 → 10,330) | 0 (0 wrong before and after) | 0 |
| n8n `packages/core` | 11 | 0 | 0 |
| n8n `packages/cli` | 1 | 0 | 0 |
| vscode | 42 | 0 | 0 |
| nest | 0 | 0 | 0 |
| this repository | 6, all in lines the change added | 0 | 0 |

On n8n the 608 are 505 `this.m()`, 89 `ident.m()` and 14 `this.field.m()`, all to another
file; 594 are stored as `parameter_type` and 14 as `field_type`. s23 had put the pairs
behind one-declaration sites at about 618 on n8n and about 87 on vscode. The n8n figure
holds. The vscode one is half: 42. Not measured why. Inferred from the two counts: s23
counted every receiver the compiler types with a union, and 144 of vscode's 802 sites are a
property of another value (`x.f`) or a variable, which this rule does not read; on n8n those
are 37 of 1,451.

**The review before the commit** (`spikes/s24-union-one-declaration/review/findings.txt`)
found three things, each reproduced as a failing test before it was fixed:

- **D175**, in `ddd2a7f` already: a call record was placed once for each (name, module,
  side) in a file, by the rule of the first record. With a value and an alias of one name,
  `new Dual()` then `c.getNode()` was placed through the alias when `x: Dual` was called
  first, and `x: Dual` had no edge when it was called second. The rule is now in the key.
- Four right edges lost, never committed: `(Exec | Load) & OnlyC` was read as the union.
  A union among the members of an intersection is passed over, as it was.
- **D176**, two cases in `ddd2a7f` already and three new: after an alias was edited, an
  incremental run kept or lacked edges a full index does not, when the edit changed the
  order of the parts, `&` to `|`, or added a part with no row. The comparison that decides
  who is resolved again now reads order, kind of edge and the unplaced marker.

**A correction to the section above.** "A guard cannot change which declaration the call
goes to when there is only one" is true of a guard that narrows to some of the members. A
guard that narrows to a subclass outside the union which declares the method again
(`x: CA | CB`, `if (x instanceof CB2) x.m()`) does change it, and the stored edge is then
to the declared type's method. That is the case accepted for a receiver declared with one
class. None was newly wrong on any corpus above.

**Not done.** The three fixes had no second review pass; the tests and the comparison above
are what check them. Receivers the extractor does not bind (`x.f.m()`, a local variable
with no annotation) are untouched. The reviewer did not try a recursive alias called
directly, enum members, or declarations merged across files.

## `expr.m()`: what the receivers are, and `new X().m()` built (2026-10-11): D177, D178

**Measured again** on the build of `616bead` (`spikes/s25-expr-chains/why-lacking-*`, the s20
script run unchanged; its cross-check holds: 10,330 pairs classified, 10,330 lacking on the
card, every "written as" row equal). `expr.m()` is 4,359 of them, the same as at s20:
nothing built since then reads a receiver that is not a name.

| What the receiver is | Pairs | What reaching it needs |
|---|---|---|
| Declared: `new X()` with nothing after it | 168 | The class constructed. Built below |
| Declared: one or more fields, no call (`a.b`, `this.b.b`, `this.b.b.b`) | 1,076 | The declared type of a field of another type |
| Declared: at least one call in the chain (`this.b()`, `new X().b().b()`, `a.b().b()`) | 1,485 | The declared return type of a method, most of them also a field's type |
| Declared, plus a type read off an argument (`Container.get(X)`, 529 of 540) | 540 | A return type that is the call's own type argument |
| Needs inference (496 of them `ReturnType<typeof f>` of an inferred return) | 1,070 | A compiler |
| Declarations lead elsewhere | 20 | Not read one by one |

The three "declared" rows sum to 2,729, the script's own count. The split of that count
into the three rows is mine, by counting `()` and `.b` in each record's `root` after its
start; a chain with both a call and a field is in the third row.

**Built: `new X().m()`.** A method called on a `new` expression written in its place is read
as `const c = new X(); c.m()` already was, by the same function (`methodOfConstructed`).
`(new X()).m()` too. Nothing after the first call is read.

| Corpus | Call pairs newly agreeing | Newly wrong | Agreeing pairs lost |
|---|---|---|---|
| n8n, 80 projects | 160 (56,403 → 56,563; lacks 10,330 → 10,170) | 0 (0 wrong before and after) | 0 |
| n8n `packages/core` | 2 | 0 | 0 |
| n8n `packages/cli` | 33 | 0 | 0 |
| vscode | 187 | 0 | 0 |
| nest | 7 | 0 | 0 |
| this repository | 3, all in lines the change added | 0 | 0 |

s25 had 168 such pairs on n8n; 160 came. The 8 that did not were not looked up.

**The review before the commit** (`spikes/s25-expr-chains/review/`: about 140 call shapes,
indexed with the change and with `616bead`, and the compiler asked at each) found no edge
lost and three it called wrong, all three stored already for `const c = new X(); c.m()`:

- **D177, fixed:** `for (var X of …)` was read as declaring `X` in the loop only, so a
  `new X()` after the loop was read as the imported class.
- **D178, open:** `import type { Tool }` beside `const Tool = Other` in one file. The value
  is read as the import. Neither the extractor nor the import rows record that an import is
  type-only. The reproduction is in the ledger row; no test holds it.
- Not a defect, kept: `new Tool().acc()` where `acc` is a getter that returns a function
  has an edge to the getter. The getter does run; the compiler names the function type in
  its annotation.

The review did not check `.js`, `.jsx` or `.tsx` files, or an incremental run. The fix of
D177 had no second pass.

**What is next, not built: the declared type of a member.** 2,561 of the pairs above, and by
s20's count about 1,450 of the `ident.m()` ones (a local constant set from a call with a
declared return type, an imported constant), wait on one thing the graph does not hold: what
a field is declared to be and what a method is declared to return. A field has no row
(D115) and a method's row has no type. The design is to be proposed and spiked before any
of it is built.

## The declared type of a member, stored (2026-10-11): proposed

**Decision taken with the user, 2026-10-11:** store what a member is declared to be as a
reference to the row of that type, placed when the file is indexed the way an `extends` is,
and store which rows a walk along a chain read, so the incremental run finds the caller
when one of them changes. The other design, the type's name kept as text on the row and
placed when a call is read, was turned down: nothing would say which callers depend on
which rows.

**Prior decisions checked.** `FINDINGS.md` §3 has no dead hypothesis about stored types or
chained receivers; its rows are about indexing cost. §1 lists no unread data that bears on
this. MAST_SPEC §10.3.1 lists a chained receiver among what the resolver does not catch;
D115 is why a field has no row. `inherited-call-edges` is the precedent for a walk over
stored references placed by other files, and D081, D174 and D176 are what that cost.

**What it holds, counted** (`spikes/s26-member-types/`, the TypeScript parser over the files
each index lists; a member is a field, a constructor parameter property, a getter, a method,
or a property or method signature of an interface):

| Corpus | Members | Saying one type name the file imports or declares | The same inside `Promise<…>` | Edges stored today |
|---|---|---|---|---|
| n8n | 55,221 | 11,281 | 1,838 | 85,039 |
| vscode | 203,151 | 55,279 | 4,785 | 303,602 |
| nest | 4,706 | 1,019 | 92 | 7,195 |

So at most 13,119 new rows on n8n beside 85,039 edges, and 60,064 beside 303,602 on vscode.
It is an upper bound: a name the file imports from a package that is not indexed has no row
to point at. On n8n, 4,787 methods have no return annotation at all; no stored declaration
reaches a call through one of those.

**Two tables, and why not rows of `edges`.** The agreed design said "edges". The primary key
of `edges` is (from, to, type): a class with fields `a: X` and `b: X` would have one row for
both, with nowhere to say which field. And every reader of `edges` would have to learn to
pass the new rows over. So they are two tables of their own, shaped as `re_export_files`
is, which the repair already reads beside `edges`:

- `member_types (owner_id, member, is_static, is_call, awaited, type_id)`: what reading
  `member` of the row `owner_id` gives (`is_call = 0`: a field, a getter) or what calling it
  returns (`is_call = 1`). `awaited = 1` when the type is written inside `Promise<…>`.
  Both ids reference `symbols` and go by cascade.
- `chain_reads (from_file_id, to_id)`: the file holds a call whose walk read the row
  `to_id`, whether or not the walk ended in an edge.

Both are in schema 1.4.0, which is not released, with no bump.

**The record and the walk.** A call record gains `through`: the members read between the
receiver the existing rules place and the method called (`this.a.b.m()` with `a` a field of
the class is the receiver `this.a`, through `b`; as built, a chain on `this` is the
receiver `this`, through `a` and `b`, so that every field is read from `member_types`). The receiver is placed as it is today.
For each member in turn, the walk reads `member_types` at the row it is on; if the row
declares the member with no stored type it stops with no edge; otherwise it looks along the
row's parents, by the same walk an inherited method is found by (first parent written, a
union only when every member agrees, a parent with no row ends it). The method is then
looked for on the last row as it is on any receiver's type.

**The incremental run.** A file is resolved again when a file it holds a `chain_reads` or
`member_types` reference into is written or deleted (the query that finds the holders of
edges reads the two tables too). A file resolved again without being written can change its
member types (a name it imports now has a row): its member types are compared before and
after, and the files that read a changed owner in a chain are resolved again. The same for
a class whose parents changed.

**Stages**, each with its tests, a review, and all five corpora run before the next:

1. The tables, the field records (an annotation naming one type, `= new X()`, a constructor
   parameter property, a getter's declared return, an interface's property), and chains of
   fields. s25 counts 1,076 such `expr.m()` pairs on n8n and 1,253 `this.field.m()` pairs
   whose field is inherited or is a member of a `this` parameter's type.
2. A call in the chain: the declared return type of a method, and `await` over
   `Promise<X>`. 1,485 pairs.
3. `ident.m()`: a local constant set from a chain, an imported constant, a destructured
   field.
4. A return type that is the call's own type argument (`Container.get(X)`): decided after
   stage 3, on what is left.

**Not known before building:** how many of those pairs mast's own name binding reaches (s25
assumed the compiler's binding), what the new rows cost an index in time, and how many
files an edit to a widely used type now re-resolves.

## The declared type of a member, stored, stage 1 (2026-10-11): built, D179 to D182

Stage 1 of the section above: the two tables, the field records, and a chain of fields.
A call in the chain, `ident.m()` and the generic step are not built.

**What was measured.** Cards of this build against the cards of `f15c28a`, made by
`s17-interface-method-rows-built/run-all.sh`; the outputs are in `spikes/s27-member-chains/`.

| Corpus | Call pairs that agree with the compiler | Newly wrong | Agreed before, lacking now |
|---|---|---|---|
| n8n, 80 projects (union) | 56,563 to 57,580 (+1,017); lacking 10,170 to 9,153 | 0 | 0 |
| n8n `packages/core` | +40 | 0 | 0 |
| n8n `packages/cli` | +217 | 0 | 0 |
| nest | +88 | 0 | 0 |
| vscode | 185,257 to 192,351 (7,096 gained, 2 lost) | 6 | 2 |
| mast | 4 lacking pairs now agree (the other changes are this change's own source) | 0 | 0 |

On n8n the `expr.m()` pairs in another file that agree went from 166 to 1,014 of 4,288.
The section above quotes s25 for 1,076 `expr.m()` pairs and 1,253 `this.field.m()` pairs
that a chain of fields could reach under the compiler's binding. The 1,017 gained were
not sorted into those two groups, so how much of each is placed is not known.

**The six newly wrong on vscode** were each read at the call site. All six are a field
narrowed by a guard before the call (`if (this.editor.hasModel())`, `subject.result
instanceof LiveTestResult`), and the edge is to the method of the type the field is
declared with. That is the edge already accepted for a receiver declared with one class.
**The two lost** are `this._register(…)` in `RPCProtocol`, which declares a field under a
computed name (`[_RPCProtocolSymbol] = true`): a class with a member nobody can name now
ends every walk (D179), and the name there is a symbol, which the syntax does not say.
Nine pairs are newly unjudged, all in one file, a copy of the compiler's checker kept as a
colorizer fixture; they were listed and not read.

**What it stores.** n8n: 8,890 rows of `member_types` and 3,021 of `chain_reads`, against
57,621 call edges (56,604 before). vscode: 40,539 and 8,624, against 198,409 (191,300).
nest: 605 and 133, against 4,037 (3,949). s26 counted 11,281 members on n8n that name one
type of their file; 8,890 have a row. The rest name something with no row, or a row that
is not a class, an interface or an alias (an enum). That split was not counted.

**What it costs.** Not measured in a way that says anything: the edges phase of one n8n
index was 21.9 s on `f15c28a`, 22.6 s and 14.6 s on two builds of this change, each a
single run on a machine doing other work. How many files an edit to a widely used type
now resolves again was not measured either.

**The review** (`spikes/s27-member-chains/review/findings.txt`) compared the chained calls
of a 16-file project with the compiler, ran 60 edit sequences incremental against full
(none differ), and applied 32 one-line mutations. Four of its wrong edges are rules that
`f15c28a` already had wrong for a call with no chain, and were fixed with tests:

- D179: a field under a quoted or a computed name did not hide the parent's member.
- D180: what a namespace of a class's name adds to its static side was not known.
- D181: a JavaScript class that sets `this.a = …`. A class in a JavaScript file now stores
  no member type, which gives up `new J().a.run()` for `a = new Tool()` there.
- D182: `{ run(): void } & X` was read as `X`.

Seven mutations survived every test where the review's own material showed the behaviour
is real; each now has a test the mutation fails. Ten more changed nothing anyone could
observe, three of them in which `chain_reads` rows are stored: redundant code, or a case
not constructed. That is open.

**Left as it is.** A state directory written by `f15c28a` and updated incrementally by
this build has none of the new rows for files that were not written since, with no signal:
the tables were added to schema 1.4.0 with no bump. A member typed `Omit<X, 'm'>` is read
as `X`, as a receiver is. A union written in an annotation starts no chain; an alias of a
union does, when every member declares the field with one type.

## The declared type of a member, stored, stage 2 (2026-10-11): a call in the chain, built, D183 to D186

Stage 2 of the section before last: a step of the chain may be a call. `ident.m()` and the
generic step are not built.

**What is stored and read.** A method stores the one type its return annotation names, as
what calling it gives (`is_call = 1`), in a class, an interface and an abstract class.
A type inside the library's `Promise<…>` is stored marked, for a field and a getter too,
and is read only at a step that is awaited. A type written `this` is stored as such (a new
column, `is_self`, in the unreleased schema 1.4.0, no bump): the walk stays on the row it
was on. Overloads store a type only when every signature says the same one. The chain may
start as before and have `a.b()`, `(await a.b())` and `(await a.b)` as steps. `f().m()`,
`a.b()().m()` and `(await a).b.m()` are not read.

**What was measured.** Cards of this build against the cards of `7712ff8`, made by
`s17-interface-method-rows-built/run-all.sh`; the outputs are in `spikes/s28-call-in-chain/`.

| Corpus | Call pairs that agree with the compiler | Newly wrong | Agreed before, lacking now |
|---|---|---|---|
| n8n, 80 projects (union) | 57,580 to 58,966 (+1,386); lacking 9,153 to 7,767 | 0 | 0 |
| n8n `packages/core` | +5 | 0 | 0 |
| n8n `packages/cli` | +382 | 0 | 0 |
| nest | +20 | 0 | 0 |
| vscode | +1,297 | 0 | 0 |
| this repository | +17, with 17 more reference pairs: lines the change added | 0 | 0 |

On n8n, 1,385 of the 1,386 are calls written `expr.m()` (agreeing 1,030 to 2,415 over both
"other file" and "same file"; lacking 3,338 to 1,953) and one is `ident.m()`. s25 counted
1,485 pairs with a call in the chain; whether the 1,385 are among those 1,485 was not
checked pair by pair.

Rows in `member_types` after this build: n8n 12,010 (3,080 of them for a call, 1,712
inside a promise, 256 `this`), vscode 54,632 (14,025; 4,190; 194), nest 922 (318; 58; 63).
`chain_reads`: 3,586, 11,130 and 216.

**The review** (`spikes/s28-call-in-chain/review/findings.txt`) compared 1,056 call sites
of four scratch projects with the compiler, ran 68 edit scenarios incremental against
full (240 states, none differ), and applied 38 one-line mutations. It found wrong edges of
five kinds. Each was run again by the author before anything was changed:

- Never committed, fixed: `await a.b<T>().m()` was read as awaiting the step `b`, by the
  grammar's reading of `await` before type arguments (D103).
- Never committed, fixed: a method declared in two bodies of one name, or under a quoted
  name beside a plain one, was read from the one declaration that stored a type. No
  return type is stored now for an owner the file declares twice or for a body with a
  method under a computed name, and `m`, `'m'` and `['m']` are grouped as one.
- **D183**, wrong on `7712ff8` for the first hop: a subclass declaring the method as
  `'make'()` or `[key]()` was not known to declare it. Fixed; the call has no edge now.
- **D184**, wrong on `7712ff8` for a field: `T & X` and `this & X` were read as `X`. Fixed.
- **D185**, wrong on `7712ff8`, open for a receiver with no chain: `(await x).m()` where
  the type of `x` has a `then`. A step of a chain is checked.
- **D186**, wrong on `7712ff8` for the first hop, **open, and this change adds a wrong
  second hop to it**: a method that a `declare module './x'` block in another file adds
  to a class. No corpus above has a newly wrong pair from it.

The fixes cost 126 agreeing pairs on vscode (1,423 gained before them, 1,297 after; the
cards before the fixes are in `before-the-review-fixes/`) and none on n8n or nest. Which of
the fixes took them was not broken down.

After the fixes 15 mutations of the new code, one or more for each fix, all fail a test
(`review/out/pins.out.txt`). The incremental scenarios were run before the fixes and not
after.

**What it costs.** The edges phase of the n8n index was 14.6 s on the card run of
`7712ff8` and 15.7 s on this one, single runs. Not a measurement of the difference.

**Left as it is.** Everything "left as it is" by stage 1. A method with no return
annotation ends the walk (4,787 methods on n8n by s26's count). A class that shares its
name with an interface in one file stores no return type at all, though most such pairs
declare each method once. `(await a.b<T>().c()).m()` is not read. A function's return type
(`f().m()`) is not stored.


## The declared type of a member, stored, stage 3a (2026-10-11): a call on a local constant

Stage 3 of the member types is `ident.m()`. It is built in two parts. This one (3a) changes
only the extractor. The other (3b: the declared type of a top-level constant and of a
function's return, so that an imported constant and `f().m()` can be walked) needs a stored
row and is not built.

**What was looked at first.** `FINDINGS.md` §1 and §3 were searched for a local constant, a
destructured name and a binding followed to its value: nothing there, read or refuted. The
classifier of s20 was run again on the index and the cards of `20cc5c3`
(`spikes/s29-ident-receivers/`). Of the 7,767 call pairs n8n lacks, 3,649 are written
`ident.m()`, and by the classifier's simulated resolver 2,248 of those can be reached by
declarations alone, 257 more with a generic step read off a call, and 1,134 need inference.
By what the name is, among the 2,248 and the 257:

| What the receiver is | Declared | With a generic step |
|---|---|---|
| a local `const` with no annotation | 751 | 250 |
| a named import of a constant | 706 | |
| a destructured binding | 514 | |
| an annotated parameter | 156 | |
| an annotated `let` or `var` | 47 | |
| a `for`-`of` variable | 27 | |
| an annotated local `const` | 16 | |
| a top-level constant of the file | 13 | 6 |

The rows are the classifier's own (`why-lacking-summary.txt`, the list under
`== ident.m()`); the rows not listed here have 6 pairs or fewer. 3a is for the first and
the third row. The second is 3b.

**The rule.** A `const` with no annotation is what it was set from, wherever it is read. So
a call on it is read as a call on that expression, by the rules a chain is already read by:
`const t = m.make(); t.run()` as `m.make().run()`. A name an object pattern takes out is the
member of that name: `const { a: { b } } = x; b.run()` as `x.a.b.run()`. The value may be a
name, `this`, a chain of fields and calls with an `await`, or another such constant (four
deep at most). A name destructured in a function's own parameter list from a parameter
annotated with one type is read the same way, from that type.

No edge is stored for `let` and `var` (the name may hold something else at the call), for an
annotated constant (its type is what the annotation says, not what the value is), for a
name with a default, a rest, an element of an array pattern, or a name under a computed key,
and for a value that is not one of the forms above (a conditional, a cast, a call of a
function). The name the value starts at must be the same declaration at the call as at the
constant. A block or a callback between the two that declares the name again ends it: the
expression is read again where the call is, and there the name would be the other thing.
That loses calls that are right (the constant keeps its value whatever is declared later),
and it is the cheap way to never read the wrong one.

Nothing is stored that was not stored before: no table, no column, no change to the walk.

**Built (2026-10-11), D187 and D188 filed.** The extractor writes the call out with the
chain it stands for (`resolveLocalSource`, `parameterSources` in
`src/ast/extractors/typescript.ts`). Tests: `src/indexer/__tests__/local-binding-chain-edges.test.ts`.

**What was measured.** Cards of this build against the cards of `20cc5c3`, made by
`s17-interface-method-rows-built/run-all.sh`; the outputs are in `spikes/s30-local-constants/`.

| Corpus | Call pairs that agree with the compiler | Newly wrong | Agreed before, lacking now |
|---|---|---|---|
| n8n, 80 projects (union) | 58,966 to 59,924 (+958); lacking 7,767 to 6,809 | 1 | 0 |
| n8n `packages/core` | +17 | 0 | 0 |
| n8n `packages/cli` | +196 | 0 | 0 |
| nest | +34 | 0 | 0 |
| vscode | +4,252 | 17 | 0 |
| this repository | +27, with 3 pairs gone: lines the change added and took out | 0 | 0 |

On n8n, 835 of the 958 are calls written `ident.m()` (agreeing 2,645 to 3,480 over "other
file" and "same file"; lacking 3,649 to 2,814) and 123 are `expr.m()`, a chain that starts
at a constant (2,415 to 2,538). The classifier counted 751 pairs on a local constant and
514 on a destructured name as reachable by declarations; whether the 835 are among those
was not checked pair by pair. `chain_reads` on n8n went from 3,586 rows to 5,140;
`member_types` is 12,010 as before.

**The 18 newly wrong pairs are one thing**, and each was opened
(`vscode-newly-wrong-sites.out.txt`): a constant narrowed between where it is set and the
call, by `instanceof` (5) or by a type guard (13: `editor.hasModel()`,
`hasReadWriteCapability(provider)`).

```ts
const editor = this._editor;
if (!editor.hasModel()) { return; }
const model = editor.getModel();   // stored: ICodeEditor.getModel; the compiler: IActiveCodeEditor.getModel
```

This is the edge the spec accepts for a parameter and a field: the method of the declared
type. vscode's card had 224 wrong pairs before this build and has 241 now; n8n's had none
and has one. They are kept. s23 looked at seeing such a guard in the syntax and was not
built.

**The review** (`spikes/s30-local-constants/findings.txt`; its own report beside it)
compared 947 call sites of four scratch projects with the compiler, ran 48 edit sequences
incremental against full (174 states, none differ), and applied 36 one-line mutations. It
found three kinds of wrong edge the change introduced. Each was seen as a failing test by
the author before anything was changed, and none was committed:

- A JavaScript constant typed by a JSDoc `@type`, on its declaration or as a cast of its
  value, was read as the value. Fixed. The cast written in place (`/** @type {X} */
  (h.tool).run()`) is wrong on `20cc5c3`: **D188**, open.
- `(await t).m()` on a constant or a destructured parameter whose class has a `then`.
  Fixed for those two; the same with a plain parameter is D185, open.
- A destructured parameter annotated with an intersection whose later part types the
  member again. Fixed. `x.tool.run()` on a parameter so annotated is wrong on `20cc5c3`:
  **D187**, open.

One more was found by the author while the review ran: a constant with an annotation was
read as its value. Fixed, never committed.

The fixes cost 7 agreeing pairs on n8n (965 gained before them, 958 after), 1 on
`packages/cli` and 17 on vscode (4,269 and 4,252), and took 1 wrong pair off n8n and 4 off
vscode. Which fix took which was not broken down. After the fixes 15 mutations of the new
code all fail a test (`author/pins.out.txt`). The incremental scenarios were run before the
last three fixes and not after.

**Left as it is.** A constant narrowed before the call (above). A constant whose value's
first name is declared again between the constant and the call: no edge, though the call
is known. `let` and `var`, an annotated local, a `for`-`of` variable, a name with a
default. A constant set from a call of a function (`const t = make()`), an imported
constant and a top-level constant of the file: 3b.

## The declared type of a member, stored, stage 3b (2026-10-11): what a function returns, and a constant another file exports

The other half of stage 3. Stage 3a read a local constant as the expression it was set
from and stored nothing. This one needs two things stored: what a top-level function
declares it returns, and what a constant a file exports is declared to be.

**What was looked at first.** `FINDINGS.md` §1 and §3 were searched for a return type, a
top-level constant and an imported constant: nothing there, read or refuted. The classifier
of s20 was run again on the index and the cards of `2a026d4`
(`spikes/s31-constants-and-returns/`). n8n lacks 6,809 call pairs, 2,814 of them written
`ident.m()` and 1,830 `expr.m()`. What this stage is for, by the classifier's simulated
resolver ("declared": reachable by declarations alone):

| What the receiver is | Pairs |
|---|---|
| `ident.m()`, a named import of a constant | 706 |
| `ident.m()`, a local `const` set from a call of a function that declares its return type | 150, and 29 more awaited |
| `expr.m()`, a call of a function: `a()` 27, `a().b()` 12, longer chains 23 | 62 |
| `ident.m()`, a name destructured from such a call | 2 |

That is 949 pairs at most (706 and 243; `ident-receivers.out.txt` and
`function-returns.out.txt`). Of the 706, 616 are a constant set to `new X()` and 68 an annotated
one; 22 are set from a call of a function, which this stage does not read. 599 of the 706
are one callee, `Container.get` of `@n8n/di`: one edge for each function that asks the
container for a service. What the container returns (`Container.get(X).m()`, 529 pairs
written `a.b()`) needs the generic step, which is stage 4.

**How an importer reaches the constant** (`import-routes.out.txt`, the same 706): the file
the import resolves to declares the constant for 679, has it behind an `export *` for 21,
re-exports it by name for 3, and 3 were not classified (an aliased import).

**The design.**

*A function.* A function has a row, so its return type is stored as a method's is: a
`member_types` row on the function's row, under the empty member name, marked as what a
call gives. The extractor writes `f().m()` as a chain that starts at `f` with that step
first (resolution `return_type`), and stage 3a's reading of a constant then covers
`const t = f(); t.m()` with no further code. The walk requires the row the chain starts at
to be a function.

*A constant.* A constant has no row in `symbols`, and every part of the resolver places a
name on a row. Two ways were weighed:

- Give a top-level constant a row (the schema names a kind `const` that nothing writes).
  Then `member_types`, `chain_reads`, the re-export markers and the repair would all work
  as they do. But every query that reads `symbols` would see the new rows: search,
  `mast_exports`, the skeleton, the caller keys of the scorecard, the value-before-type
  rule of D121, and a class that extends a constant (a mixin), where a parent with a row
  and no members lets a walk go on that now stops. That is a change to what mast shows
  and a review of some fifteen queries. Held in reserve.
- Store the constant's type in a table of its own, keyed by file and name
  (`constant_types`), and look it up only where a call's first name has no class or
  function row. Chosen: nothing a tool shows changes. By the route it reaches 700 of the
  706 (a named re-export is not followed, and that is said in the spec), and by what the
  constant is 684 (the 22 set from a call have no stored type). How the two overlap was
  not counted.

The lookup takes the constant from the file the import resolves to, or from the single
file behind that file's `export *` rows that exports anything of the name. A file that
has another export of the name, and two files behind the stars with it, give no edge.

Repair of an incremental index cannot use `chain_reads` for a constant, which has no row
for a reader to leave one on. The constant's type is read before and after its file is
written or resolved again, with the member types, and the files that import the name are
resolved again when it differs. The type's own row is recorded in `chain_reads` as for
any chain.

**Built, and what the review changed.** The first build was reviewed before any commit
(`spikes/s32-constants-and-returns-built/review/`): 777 call sites of six scratch projects
against the compiler, the incremental index against a full one over 320 steps, and 66
one-line mutants. It found, and the author ran each again before acting on it:

- **A name the barrel exports itself, with no row, was invisible (D189).** The lookup read
  "no row and no stored type of that name in the module's file" as "the file does not
  export it" and went behind the file's `export *`. So `export const made = { … }` in
  front of a star took the type of another file's `made`. Fixed by recording every name a
  file exports that has no row, with no type when it says none; the table is now that list,
  and `type_id` may be null. The row lookup that imports and calls use stops at such a name
  too, which also removes a wrong `import` edge that `2a026d4` already stored when the name
  in front of the star was a function made by a call.
- **A constant read through a star was not placed again when the stars changed (D190).**
  Fixed by making the recorded names part of a file's export surface, so the repair that
  already finds the importers of a changed name finds these.
- **`using x = …` was not a local (D191).** The grammar parses it as an assignment. Fixed.
- Three that are rare and are left open: an overload added to a function by a module
  augmentation in another file (D192), `(await X).m()` on a constant whose class has a
  `then` (the open part of D185), and `new C()` where `C` is an interface beside a
  `declare const C` whose constructor gives another type (D193). None was counted on a
  corpus.

After the fixes the review's projects have 7 edges the compiler does not have, from 30 on
the build it was given and 6 on `2a026d4`: the three left open (5 edges, two of them
stored by `2a026d4` as well), one narrowed by `instanceof`, and one in a file that does not
compile. Its incremental suites differ from a full index at 0 of 320 steps, from 28. 31
mutants of the final code against the stage's test file: 27 killed; the 4 that survive
were read and change no edge (`findings.txt`).

**Measured** against the cards of `2a026d4`, with the fixed build (`spikes/s32-constants-and-returns-built/`):

| Corpus | Agreeing call pairs gained | Lost | Newly wrong |
|---|---|---|---|
| n8n, 80 projects | 922 (59,924 to 60,846; lacks 6,809 to 5,887) | 0 | 0 (1 wrong before and after) |
| n8n `packages/core` | 40 | 0 | 0 |
| n8n `packages/cli` | 499 | 0 | 0 |
| nest | 3 | 0 | 0 |
| vscode | 2,517 | 0 | 7 |
| this repository | 3, and 25 pairs of code new in this change | 0 | 0 |

On the n8n union, 241 agreeing edges are stored as `return_type` and those stored as
`static_method` go from 711 to 1,393; one edge that was `field_type` is stored by another
rule now. By how the call is written: `ident.m()` in another file 3,323 to 4,165, in the
same file 157 to 167, `expr.m()` in another file 2,497 to 2,567. The 922 is under the 949
the classifier gave as the most; which of the 949 are not among them was not looked at.
The n8n index holds 8,092 exported names with no row, 934 of them with a type, and 3,065
function return types. The corpus cards did not move with the review's fixes: every
count above was the same on the build before them.

The 7 newly wrong pairs on vscode are one thing, opened at each site
(`vscode-newly-wrong-sites.out.txt`): a local set from a function declared to return
`ICodeEditor | null` (or `INotebookEditor | undefined`), then called after a `hasModel()`
guard declared `this is IActiveCodeEditor`. The edge goes to the declared type's method,
which is the difference accepted on 2026-10-10.

Index time on n8n, edges phase, two runs each: 17.8 s and 18.6 s with this build, 19.4 s
and 23.1 s with a build of `2a026d4` run afterwards on a busier machine (its parse phase
took 51 s and 54 s against 43.5 s). No slowdown is shown, and this is not a controlled
comparison. The first fixed build did cost about 7 s there, a walk of the stars for every
name resolved; the names are now looked up by name first, and the stored edges of n8n are
the same with both (one hash over all 89,323).

**Left as it is.**

- A named re-export of a constant (`export { X } from`) is not followed: 3 of the 706.
- A constant set from a call (22 of the 706), `let`, `var`, and JavaScript constants store
  no type.
- A constant that shares its name with a type its file exports (`export const X` beside
  `export type X`) gets no edge. The review points out this is a common pattern; how many
  n8n pairs it costs was not counted.
- Two files behind the stars with the name give no edge, including where one stands in
  front of the other in a nested barrel.
- D192, D193 and the open part of D185, above.
- What `Container.get(X)` returns (529 pairs written `a.b()`), which is stage 4.

Not checked: the watcher path and `--checker` mode; the review's 15 surviving mutants for
which it found no differing input; the nest and vscode cards were made with the build
before the lookup by name, and are taken to be unchanged because the n8n edges are.

## The declared type of a member, stored, stage 4 (2026-10-11): a return type that is the call's own type parameter — looked at, not built

**What was looked at first.** `FINDINGS.md` §1 and §3 were searched for a generic return, a
type argument and `Container.get`: nothing there, read or refuted. The classifier of s20 was
run again on the n8n index and the 80-project card of the stage 3b build
(`spikes/s33-generic-step/`; the index's edges are those of `6177448`). n8n lacks 5,887 call
pairs. By the classifier's simulated resolver 2,772 are reachable by declarations alone,
929 more with a generic step read off a call, and 2,177 need inference.

**The 929 are one callee.** Grouped by the call the type is read off, as written in the
source (`generic-callees.mjs`, `generic-callees.out.txt`):

| How the call is written | Pairs | The call is `Container.get(X)` | Not found by the script |
|---|---|---|---|
| `expr.m()` (`Container.get(X).m()`) | 540 | 533 | 7 |
| `ident.m()` (`const s = Container.get(X); s.m()`) | 257 | 251 | 5, and 1 `entityManager.findOne(X)` |
| `this.field.m()` (`logger = Container.get(Logger)` on the class or a class above) | 132 | 25 | 107 |

The 107 are fields the script does not follow: 82 are inherited (the ones opened are
`this.logger` of the commands, declared on their base class), and 28 are constructor
parameter properties with a default. They were not opened one by one. Two sites in n8n
write the type argument out (`Container.get<X>(…)`).

The callee is `get<T>(type: ServiceIdentifier<T>): T` in `packages/@n8n/di/src/di.ts`, where
`ServiceIdentifier<T>` is `Constructable<T> | AbstractConstructable<T>` and those are
`new (...args: any[]) => T` and its abstract form, all three in the same file. So the type
parameter is not the parameter's annotation: it is what the constructor the parameter
takes constructs, two aliases down.

**The second corpus has another shape (n ≥ 2).** vscode has 5,286 sites written
`accessor.get(IX)`, `instantiationService.get(IX)` or `services.get(IX)` (a text count over
`src/`, not pairs, and not checked against the card). Its callee is
`get<T>(id: ServiceIdentifier<T>): T` too, but there `ServiceIdentifier<T>` is an interface
with a call signature and a `type: T` member, and the argument is no class: it is
`export const IX = createDecorator<IX>('x')` beside `export interface IX`. A rule that
reads "the class passed is the type" gives nothing there. Reading it needs the constant's
type from the explicit type argument of the call it is set to, which is a different rule.
nest has no site of either shape in its non-test sources.

**The rule n8n needs, as a sketch, not decided.**

- The extractor marks a method or function whose declared return type is exactly one of
  its own type parameters `T`, and exactly one of whose parameters is annotated with a
  constructor of `T`: `new (...) => T`, `abstract new (...) => T`, or a generic alias
  declared in the same file that is one of those, or a union of them, applied to `T`. The
  record says which parameter. A parameter annotated `T` itself is not this: `f(X)` then
  returns the class, not an instance.
- A step of a chain that is a call carries the names of its arguments that are bare
  identifiers and no local. Where the walk reaches a marked member it reads the argument
  in that position as a value in the calling file, and goes on from that class's instance
  side when it is a class.
- Stored as a `member_types` row with the parameter's position in place of a type.
- By the table above this reaches at most the 540 and the 257. The 132 on a field also
  need a field with no annotation read as what it is set to (stage 3a's reading, for a
  field), which is a separate step.

**Open, for the user.** Whether to build the n8n rule alone, or also the vscode one (a
constant set to a call with an explicit type argument), which is larger, was not designed,
and is where most of the sites are.

## Stage 4, built for n8n's shape (2026-10-11), D194 filed

The open choice above was not answered. The n8n rule is needed whichever way it goes, so
it was built alone; the vscode rule stays in reserve, not designed.

**The rule as built** (`MAST_SPEC.md` §10.3.1, "A call that returns what the class it is
given constructs"). The sketch above, with these differences. `T` may be written nowhere
else in the parameter list: not in another parameter's annotation or default value, not
in a `this` parameter, not among what the constructor type takes. The function is
declared one way (one signature). A call that writes its type arguments, or has a spread
among its arguments, carries no names. The position is a nullable column
`member_types.argument`; schema 1.4.0 is not out and is not bumped, so an index made on
this branch before this commit has to be deleted (the review's F3). A step of a chain
carries the names (`ChainStep.args`), each placed by its own import, and the walk requires
the row it finds to be a class.

**The review** (`spikes/s34-generic-step-built/findings.txt`) was run on the first build
before any commit. It compared the calls of six scratch projects with the compiler and ran
nine edit sequences, an incremental index against a full one at each step.

- Wrong edges: one cause, D194. `T` written in a `this` parameter or in a default value
  was not seen, and the class given was read for it alone. Run again by the author with
  the review's script and as failing tests, then fixed.
- Incremental: no step differed. With the fixed build, run by the author: 69 steps, all
  the same as a full index, and no edge of the six projects that the compiler has elsewhere.
- Of 35 single mutations of the first build, 17 passed the new tests. Four had an input
  that compiles; each is now tested. Two guards for a rest parameter and one for a nested
  parameter could not fire and were removed. After the fixes 14 mutations of the guards
  were run by the author and all fail a test (`author-mutants.out.txt`).
- One thing is kept with no test that needs it: the position in the text an incremental
  run compares (`readMemberTypes`).

**Measured** with the fixed build against the cards of `6177448` (`spikes/s34-generic-step-built/`).
The first build's cards are in `before-the-review-fixes/` and have the same figures.

| Card | Agree, before → after | Lacks, before → after | Wrong, before → after |
|---|---|---|---|
| n8n, 80 projects | 60,846 → 61,635 (+789) | 5,887 → 5,098 | 1 → 1 |
| n8n `packages/cli` | 22,422 → 23,094 (+672) | 1,788 → 1,116 | 0 → 0 |
| n8n `packages/core` | 1,127 → 1,148 (+21) | 77 → 56 | 0 → 0 |
| nest | 4,084 → 4,084 | 319 → 319 | 0 → 0 |
| vscode | no pair changed bucket | | 0 newly wrong |
| mast | +34, all in code this commit adds | 42 → 42 | 0 → 0 |

The spike's ceiling for n8n was 797 (540 + 257); 789 were reached, and the 8 others
were not opened. The n8n index stores one row with a position, `ContainerClass.get`. So
on the corpora this is still one callee: nest and vscode have none the rule reads, and
its generality rests on the unit tests and the review's projects, not on a second
codebase. The edges phase of the n8n index, timed in turn with the build of `4970b03`:
18.8 s and 18.4 s before, 18.8 s and 18.5 s after (`n8n-index-timing.out.txt`).

**Left as it is.**

- A field with no annotation set from the call (`protected logger = Container.get(Logger)`,
  then `this.logger.m()`): the 132 pairs of the third row of the table above. It needs a
  field's type read from another file's stored member, which the order the rows are
  written in does not allow today.
- vscode's `accessor.get(IX)`, where `IX` is a decorator constant beside an interface.
- A constructor type written as an interface with a construct signature (nest's
  `Type<T>`), an alias imported from another file, and a return type of `Promise<T>` or `T[]`.
- A receiver declared with a union written in place: no chain starts there.
- Not checked: JavaScript with JSDoc, declaration files, an overload added by a module
  augmentation (D192 is open for the same thing on a return type).

## The reserve rule for vscode's `accessor.get(IX)`, spiked (2026-10-11): not built

Asked for before step 2. `spikes/s35-decorator-argument/`; nothing in `src/` changed.

**What was looked at first.** `FINDINGS.md` §1 and §3: nothing on a decorator constant or
a type argument, as for stage 4. The card is the vscode card of `13071ca`
(200,417 agree, 35,683 lacks, 248 wrong).

**What is written there.** `get<T>(id: ServiceIdentifier<T>): T` on the interface
`ServicesAccessor`, where `ServiceIdentifier<T>` is an interface with a member `type: T`;
and 634 constants set to `createDecorator`, declared
`createDecorator<T>(serviceId: string): ServiceIdentifier<T>`. Of those, 623 are
`export const IX = createDecorator<IX>(…)` with the constant named as the type, 7 name
another type, 4 write no type argument. No constant name is declared with two types.
17 more are made by `refineServiceDecorator`.

**What a rule would reach** (`reach.mjs`, `reach.out.txt`; a simulation with the
TypeScript parser, resolving nothing: it takes any `x.get(IX)` where `IX` is one of those
constants, says the call goes to `X.m`, and reads the card for the compiler's answer).

| Sites `E.m()` where `E` is `x.get(IX)`, written in place or through a `const` | 3,926 |
|---|---|
| The compiler's target is `X.m` or on a type `X` extends, and mast lacks the pair | 2,828 sites, 2,212 distinct pairs |
| mast has the pair already | 20 |
| The compiler's target is on a type `X` does not extend | 4 |
| The compiler has no call pair of that method name for the caller | 39 |
| The card has no caller of the name the script gives the enclosing declaration | 1,035 |

- 2,212 pairs is 6.2% of what vscode lacks. By form, 2,576 of the 2,828 sites go
  through a `const`, which stage 3a already reads as the expression.
- The 4 were all opened. Each is a constant narrowed by `instanceof` before the call
  (`if (ls instanceof SimulationLanguageFeaturesService) ls.teardown()`), the kind
  accepted since stage 3a.
- The 1,035 were not opened. The first twelve the script prints are in one test file,
  at calls it found no named declaration around. The script names the enclosing declaration by its own rule, so some of these are its
  misses and some are calls outside any declaration mast has a row for. Unmeasured which.
- A first run read through `as` and showed 43 on another owner; all were
  `(accessor.get(IX) as Impl).m()`. mast reads no cast, and the script now does not either.
- `get` is called on a name spelled `accessor` at 3,825 of the sites. The simulation does
  not check what `get` is. A rule would, by the declaration.

**A second codebase has the same two facts under other names (n ≥ 2, text only).**
backstage: `createApiRef<T>(config): ApiRef<T>` (128 written with a type argument) and
`useApi<T>(apiRef: ApiRef<T>): T`, used as `const catalogApi = useApi(catalogApiRef)`
301 times and as `useApi(ref).m(` 6 times (`other-corpora.out.txt`; counts over text,
judged by no compiler, and backstage has no card). There the generic type is an alias
of an object type with a second, defaulted parameter, the consumer is a function, and
the constant is not named as its type. The seven other checkouts have neither.

**So the rule, if built, is the general one and not a reading of vscode's naming:**

1. A function or method declared to return `G<T>` for its own type parameter `T` stores
   that (`createDecorator`, `createApiRef`).
2. A constant set to a call of such a function that writes the type argument stores the
   type written, with the generic type it is an argument of (`constant_types`).
3. A function or method whose return type is its type parameter `T`, with one parameter
   annotated `G<T>` and `T` written nowhere else, stores the position and `G`, as stage 4
   stores a position.
4. The walk, at such a call, reads the constant written at the position, requires its
   `G` to be the same row as the callee's, and goes on from the type argument.

Sound for an interface or class `G` (the compiler infers `T` from the type argument of
the same generic type). For an alias, as in backstage, it holds when the alias is an
object type that mentions `T`; that is inferred from the language, not measured. A
shortcut that reads `IX` as the interface of the same name would be vscode's alone and
would have nothing to check `get` against.

**What it costs to build.** Three stored facts where stage 4 added one, two of them
on a constant, which has no row: `constant_types` gets a type argument, and the
repair of a constant read through `export *` (D189, D190) has to carry it. An
estimate from the size of stage 3b and stage 4, not a measurement.

**Open, for the user: build it, and when.** For: 2,212 pairs measured on vscode, a
second codebase with the shape, no wrong edge in the simulation beyond the accepted
kind. Against: it is the largest addition to what a constant stores so far, and the
vscode gain is 6% of that card's lacking pairs. Held in reserve until answered.

## Step 2, several edges for one call: measured again before building (2026-10-11), not built

`spikes/s36-union-several-edges/`; nothing in `src/` changed. s23 measured this on the
build of `ddd2a7f`, before the one-declaration rule and stages 1 to 4, and left one thing
open: rule C2 was shaped on vscode's 59 narrowed sites and tested on no others.

**Questions, written before the runs.**

1. On today's vscode card, how many edges would several edges per call store with C2,
   and how many lacking pairs is that?
2. Is there a corpus other than vscode with a narrowed several-declaration site, to test
   C2 on sites it was not shaped on?

**1. vscode, card of `13071ca`** (`vscode-summary.txt`, `vscode-narrowing.json`,
`vscode-gain.json`). The site counts are those of s23, as they should be: they come from
the compiler and from which methods have a row.

| | Sites | Edges |
|---|---|---|
| Members lead to several declarations | 358 | |
| … the compiler names the same set / fewer / other | 294 / 59 / 5 | 1,224 / 176 / – |
| C2 keeps | 204, every one "the same set" | 951 |
| C2 refuses | 154 (the 59, the 5, and 90 of the 294) | |

951 edges is the most the rule can add: 2.7% of the 35,683 pairs vscode lacks. Matched to
lacking pairs by file and target, as s23 did, the kept sites match 1,028; that is more
than the edges they would store, so the match by file overcounts and 951 is the bound.
31 of the 204 sites are one alias with sixteen targets each (`ContextKeyExpression`),
496 of the 951 edges. By how the union is written: 93 inline, 81 behind a name, 30 a name
with `| undefined` or `| null`. The first is the writer's path, the other two the walk's.

**2. Eight other corpora** (`nest-summary.txt`, `other/`; `other-corpora.sh`).

| Corpus | Sites with a union receiver | Several declarations | Narrowed | C2 refuses |
|---|---|---|---|---|
| vscode | 802 | 358 | 59 | 154 |
| n8n (s23, not run again) | 1,451 | 14 | 0 | 4 |
| langchainjs | 31 | 5 | 0 | 1 |
| nest | 11 | 3 | 0 | 0 |
| opentelemetry-js | 2 | 2 | 0 | 0 |
| strapi | 18 | 1 | 0 | 0 |
| directus, backstage, pulumi | 8, 20, 1 | 0 | 0 | 0 |

No corpus but vscode has a narrowed site. So C2 is still untested outside the sites it
was fitted to, and nothing here can test it.

Limits of the six run for this spike (directus to pulumi): tracked files only, no
`node_modules`, one program per corpus under the root `tsconfig.json` where there is one,
no scorecard. A union with a member from a package is not counted. A text count of
annotations written as two capitalised names with `|` gives the same order: 1,005 in
vscode's `src`, 117 in backstage, 57 in langchainjs, 43 in strapi.

**What this says.** Several edges per call is a vscode rule: 951 edges there at most,
and 47 across the other eight (the edges at the several-declaration sites C2 keeps:
n8n 27, langchainjs 8, nest 6, opentelemetry-js 4, strapi 2; counted, not scored). It needs a column on `edges`
for "one of N", a guard read by the extractor at every call on a union receiver, the
writer's map from a call to one row made a map to several, and the walk's `ONE_OF` step
returning several rows. The guard rule that keeps it from a wrong edge has one corpus
behind it.

Set beside the decorator rule above (2,212 pairs on vscode, a second codebase with the
shape, no guard needed), this is the smaller gain for the larger risk.

**Open, for the user.** Recommended: hold step 2 in reserve with what is measured here,
and if one of the two is built, build the decorator rule. Not built until answered.

## Stage 5, the carried-type rule, built (2026-10-12), D195 and D196 filed

Chosen after the two spikes above: step 2 stays in reserve, and the reserve rule for
vscode's `accessor.get(IX)` is built, as a general rule that does not name vscode's types.

**Checked first** (`FINDINGS.md` §1 and §3, and the sections above). No committed journal
holds what a generic call returns for a constant given to it; s35's simulation is the only
prior measurement and is what this build is measured against. No dead hypothesis covers it.

**The rule as built** (`MAST_SPEC.md` §10.3.1, "A call that returns what the constant it is
given was made for"). Three things are stored, each by the file that writes it:

- a top-level function of one type parameter `T` that returns `G<…T…>` stores the place of
  `T` among the type arguments (`member_types.type_argument`);
- a top-level `const x = make<X>(…)`, bare callee, one type argument naming one type, no
  annotation, stores the function's row and the row of `X` (`made_constants`, a new table);
- a method or function `get<T>(id: G<…T…>): T`, with `T` in no other parameter and one
  signature, stores the position of the parameter, `G` and the place of `T`.

The walk puts them together at `a.get(x)`: it finds the constant by the bare name (the
calling file's own, the module's exported one, or the one of the single file behind its
stars), requires the function that made it to return the same `G` by its row with `T` at
the same place, requires `G` to be an interface or a class, and goes on from `X`. Schema
1.4.0 is not out and is not bumped: an index made on this branch before this commit has to
be deleted (the review's C1, as for stage 4).

**How the tests came to be.** The code was written before its tests were seen to fail,
which is not the order this repository asks for. What stands in for the red runs is
`spikes/s37-carried-type-built/mutants.py`: 28 single mutations of the final build, each a
guard or a lookup removed, of which 27 fail a test. The 28th is the place of the type
argument in the text an incremental run compares (`readMemberTypes`): kept with no test
that needs it, as stage 4's position is, since the function's file cannot change that place
without being written again and the holders of its rows are resolved again for that. A
test moves the place in each of the two files and compares with a full index. The two
fixes that followed the review were each written test first.

**The review** (`spikes/s37-carried-type-built/findings.txt`) was given the first build
before any commit. It compared the calls of scratch projects with the compiler and ran
edit sequences, an incremental index against a full one at each step.

- Wrong edges: one cause, D195. The first build read the type argument through any generic
  type. Through an alias the compiler infers from what the alias stands for:
  `type Token<T> = string | symbol` gives it nothing and the call returns the default or
  the constraint of `T`. A first fix (no default, no constraint) was replaced after the
  author ran `type Keys<T> = keyof T` on it and still got an edge the compiler does not
  have. The rule now reads an interface or a class only. With the final build, run by the
  author on the review's six projects: 131 call sites asked of the compiler, 24 edges
  stored, none placed elsewhere by the compiler.
- A crash, D196: one query of `findFilesWithEdgesInto` bound its list of file ids twice,
  and an incremental run over more than 16,383 changed files failed with `too many SQL
  variables`. Two queries now.
- Incremental: the review found no step that differed, on the first build. On the final
  build only the 20 steps of the test file were run.
- A module augmentation that adds a signature to the interface is followed past, as D192
  (open) has it for a return type. Not run on the commit before this one.

**Measured** with the final build against the cards of `13071ca`
(`spikes/s37-carried-type-built/`). The first build had the same vscode figures
(`first-build-vscode-analysis.out.txt`).

| Card | Agree, before → after | Lacks, before → after | Wrong, before → after |
|---|---|---|---|
| vscode | 200,417 → 202,583 (+2,166) | 35,683 → 33,517 | 248 → 249 |
| n8n, 80 projects | 61,635 → 61,635 | 5,098 → 5,098 | 1 → 1 |
| n8n `packages/cli` | 23,094 → 23,094 | 1,116 → 1,116 | 0 → 0 |
| n8n `packages/core` | 1,148 → 1,148 | 56 → 56 | 0 → 0 |
| nest | 4,084 → 4,084 | 319 → 319 | 0 → 0 |
| mast | +28, all in code this commit adds | 42 → 42 | 0 → 0 |
| the fixture | +15, the new `carried-type` package | +6, by design | 4 → 4 |

s35's simulation gave 2,212 pairs for vscode; 2,166 were reached and the 46 others were not
opened. The one pair newly wrong is `saveSelectedEditors` in
`src/vs/workbench/contrib/files/browser/fileCommands.ts`: the receiver is narrowed by
`instanceof EmbeddedCodeEditorWidget` and the edge is to the declared type's
`ICodeEditor.getModel`, the kind accepted earlier. s35 counted 4 narrowed sites; whether
this is one of them, and why the other three are not newly wrong, was not looked at.

What the vscode index stores (counted from the graph of the final build): 823 constants,
817 of them made by `createDecorator` (605 by the one in `src/vs`, 212 by its copy in
`extensions/copilot`); 38 members that return what an argument carries; 391 files whose
walk read the row of a function that made a constant. So the gain is one function's
constants, as stage 4's was one callee.

**A second codebase was looked for and not found** (`backstage.out.txt`, commit
`25463a867ce7`, a copy with no install). backstage's `useApi<T>(apiRef: ApiRef<T>): T` is
stored as a function that returns what its argument carries, and no constant given to it is
read: 0 files. Read at the source, not counted site by site: of the 68 top-level constants
set to `createApiRef<…>`, 18 are written `createApiRef<X>().with({…})`, a call on what the
call returns, which the rule does not read; the others import the function by its package
name, which does not resolve in a copy with no install. `ApiRef` there is also an alias,
which the final rule would not read either. nest stores no constant and n8n 14, and
neither's card changed. The rule's generality
therefore rests on its unit tests and the review's projects, and on one codebase.

**Cost.** The n8n index timed in turn with a build of `92d9a16` (the same `src/` as
`13071ca`), two runs each, nothing else of the session running
(`n8n-index-timing.out.txt`): parse 48.1 s and 47.4 s before, 48.7 s and 47.8 s after;
edges 22.5 s and 20.4 s before, 21.3 s and 20.8 s after. The difference between builds is
inside the difference between two runs of one build. vscode, where the rule does its work,
was not timed in turn: its three whole-index runs on this branch took 375 s, 319 s and
324 s against 368 s for the baseline card, each with other work on the machine.

**Left as it is.**

- A parameter with no annotation that takes the value in a callback
  (`invokeFunction(accessor => accessor.get(IX).m())`): the parameter has no stored type.
  How many vscode sites this is was not counted; the fixture has one (`inACallback`).
- A generic type that is an alias, including those the compiler does infer through.
- A function with two type parameters (`refineServiceDecorator`, 17 constants in vscode),
  a builder (`make<X>().with(…)`), a constant with an annotation, a constant re-exported by
  name or exported in a list after it is declared.
- The lookups of a name among the files behind a module's stars reserve their parameters
  now, with no test: it would take 32,764 files behind one module.
- Not checked: query-time refresh under `mast serve`, circular `export *`, `export type *`,
  `.mts`, a JavaScript caller.

## Step 2, several edges for one call: the design, written before the code (2026-10-12)

The user chose to build step 2 after stage 5. Nothing new is measured in this section; the
numbers it plans against are those of s23 and s36 above (951 edges on vscode at most, 47
on the other eight corpora, rule C2 fitted to vscode's 59 narrowed sites and tested on no
others).

**Checked before writing this.** `FINDINGS.md` §1 and §3 were searched for `union`,
`narrow` and `several edges`: no entry, so no unread data and no dead hypothesis bears on
it. The prior decisions that do: "better no edge than a wrong one"; an edge to the
declared type's method on a narrowed receiver is acceptable; new columns go into the
unreleased schema 1.4.0 with no bump; the one-declaration rule (D175, D176) stays as it is.

**What is stored.** A call on a receiver declared with a union, whose members lead to
N > 1 declarations of the method, gets one `POTENTIAL_CALL` edge to each, and each of those
edges has `edges.one_of = N`. `one_of` is null on every other edge. When the same caller
also calls the same target by a rule that names one declaration, the row is that one's and
`one_of` is null, whichever was written first.

**When nothing is stored**, as today: a member of the union that is not placed, or that
has no declaration of the method, or a guard on the receiver (rule C2 of s23, ported from
`narrowing.mjs` to the tree-sitter tree, with the same enclosing function and the same
"before the call").

**Where each part goes.**

| Part | Where |
|---|---|
| The guard | the extractor: `receiverTested` on a call record whose receiver has a declared type (`parameter_type`, `field_type`) and no chain |
| A union written at the declaration (`x: A \| B`) | the writer: the group of records the call already has is stored when every one is placed, instead of only when they share a row |
| A union behind a name (`type Ctx = A \| B`), alone or in a written union | the writer, after the ordinary walk has found nothing: the alias's `ONE_OF` members are each walked as the ordinary walk does, and one that is itself such an alias is opened the same way |
| Readers | `queryVerifiedCallers` leaves `one_of` edges out, so `mast_callers` and `mast_rename_impact` do not list them as verified; both list them among the review sites with the reason `one_of_several_targets` and N |

Not read: a union reached in the middle of a chain (`a.b.m()` where `b` is declared with
one), a union that is the class side (`typeof A | typeof B`), an intersection that holds a
union. The walk itself (`firstAbove`) still answers one row or none, so nothing else that
uses it changes.

**Built in two parts, each tested and measured against the cards of `097ddc0` before the
next:** first the column, the guard, the written union and the readers; then the union
behind a name.

**What would make this wrong, looked for at each part.** A new `wrong` pair on any card;
any of the 85 edges at the narrowed sites C2 catches stored; a pair that agreed before and
no longer does; index time on n8n outside the run-to-run difference.


## Step 2, several edges for one call: built (2026-10-12)

Built as designed above, in two parts measured one after the other, then reviewed, then
changed. Every figure below is measured against the cards of `097ddc0` unless it says
otherwise; the files are in `spikes/s38-union-several-edges-built/`.

**What is stored.** `edges.one_of`, null for every edge there was before. A call on a
receiver declared with a union whose members lead to N > 1 declarations has an edge to
each, with `one_of = N`, unless the receiver is tested before the call. `mast_callers` and
`mast_rename_impact` list such a call in `potential_matches` with
`reason: "one_of_several_targets"`; it is not a verified caller and is not walked through.

One thing in the design section is not what was built: it says an intersection that holds
a union is not read. An alias with one named part and members written out
(`type C = Ctx & { extra(): void }`) is read through to that part, for a method the
written members do not name. An intersection of two names is not opened.

**Agreeing call pairs gained, and what is wrong (measured).**

| Corpus | `097ddc0` | Part 1 | Part 2 (reviewed) | Final | Wrong, before and after |
|---|---|---|---|---|---|
| vscode | 202,583 | +144 | +315 | +266 (202,849) | 249, 249 |
| n8n, 80 projects | 61,635 | +12 | +15 | +18 (61,653) | 1, 1 (the same pair) |
| n8n cli | 23,094 | +6 | +6 | +6 | 0, 0 |
| n8n core | 1,148 | 0 | 0 | 0 | 0, 0 |
| nest | 4,084 | 0 | 0 | 0 | 0, 0 |
| shapes fixture | 248 | +6 | +12 | +12 | 4, 4 |

No pair that agreed was lost on any corpus at any of the three builds. The index of the
final build holds 266 marked rows on vscode (from 91 callers) and 18 on n8n (from 6): each
is a pair the compiler has too. nest has none. The three narrowed calls of the
`union-receiver` fixture store nothing.

s23 gave 951 edges as the most vscode could gain. 266 is what it did gain; where the rest
goes was not traced (unmeasured). The final rule refuses more than C2 did: 49 pairs fewer
than the reviewed build on vscode, and 3 more on n8n, where the final rule no longer reads
a test in a function written beside the call's (inferred from the change in the rule, not
traced pair by pair).

**Time (measured, poorly).** Another session's tests were loading the machine for most of
the runs. vscode: 487 s and 551 s on a build of `097ddc0`, 627 s and 449 s on the reviewed
build, in turn; 382 s on the final build later, with less load. n8n: 133 s on the final
build, 129 s on `097ddc0` earlier the same day. This shows no slowdown and cannot rule out
a small one. A file made to be slow for the reviewed build (D199) takes the same time on
the final build as on `097ddc0`.

**The review, before the commit.** A separate pass given the reviewed build found three
defects, each run again by the author first (`findings.txt`):

- D197: once `mast index --checker` had run, a marked call was in neither list of the two
  tools. Fixed in `collectPotentialMatches`.
- D198: eleven wrong marked edges on a project of the review's, after forms of narrowing
  rule C2 does not read. The rule was widened (MAST_SPEC §10.3.1 has it whole): a
  comparison wherever it is written, `for` and `case`, a constant set to a property of the
  receiver or taken from it by a pattern, a call given the receiver, and a test in a
  function around the call's. It also stopped reading a test in a function beside the
  call's, which for a top-level arrow function had been every function of the file.
- D199: the walk for tests was slower than linear in the length of a condition. One walk
  of the tree now.

On five of the review's projects the final build stores 122 marked edges, none to a
declaration the compiler does not name for the call.

The readers of the `edges` table, as the review listed them from a grep of `src/` for
every select, insert and delete on it and for `from edges` and `join edges`: the three
places of `queryVerifiedCallers` (all filtered on `one_of IS NULL`), `queryOneOfCallers`,
five queries of `queries.ts` and three of `populate.ts` and `importer-repair.ts` that read
parent, implements and re-export edges only, `findFilesWithEdgesInto` (any type, for
repair, where a marked edge must count), two deletes, and the checker pass's insert.
`eval-suite/graph-scorecard.mjs` reads call edges without regard to `one_of`, which is why
the cards above count them. The author checked the three verified-caller places and the
checker insert, not the rest.

**Tests.** `union-several-edges.test.ts` and `one-of-callers.test.ts`. The code was
written before most of its tests were seen to fail; `mutants.py` stands in for those red
runs, and the tests for the review's findings were each seen to fail first. 59 of 61
single mutations of the final build fail a test. The other two are judged equivalent by
reading the code: `queryOneOfCallers` drops unmarked rows again after its query (Q4), and
a row found twice is counted once further on (P17), unless every member of an alias led
to the one row and the ordinary walk had not found it, which nobody could write.

**Not done, and not known.**

- The rule for a tested receiver is a list of forms. No form it misses is known; the
  review found eight the first list missed, so there may be more.
- It was shaped on vscode and on the review's projects. n8n has 18 marked rows and no
  narrowed site to test it on.
- `mast serve` and its watcher were not driven; the tools were, through `mast query` and
  the test seam.
- A state directory made on this branch before this commit has no marked edges until a
  full index: the column is added, the rows are not rewritten.


## Why each pair is still lacking after step 2, n8n and vscode (2026-10-12): spike only

**Asked.** With step 2 in, what the remaining gap is made of on both corpora: how much of
it a walk over declarations reaches, how much needs the compiler's inference, and which
groups are large enough for a rule. The classification of s20 had been run again at each
stage on n8n (last in s33, 5,887 pairs) and never on vscode.

**Checked first.** `FINDINGS.md` §1 and §3 were searched for a classification of lacking
pairs and for the groups named below: nothing. This proposal already holds s20, s25 and
s33 for n8n, and the reserve rule for `accessor.get(IX)` for vscode; none classifies
vscode's lacking pairs.

**Measured** (`spikes/s39-what-still-lacks-after-step-2/`, build of `f2abfd0`; distinct
call pairs, each classified by its first call site; both cross-checks against the cards
pass with none not found again):

| | n8n, 80 projects | vscode, one program |
|---|---|---|
| Lacking pairs | 5,080 | 33,251 |
| A walk over declarations reaches the compiler's target | 2,754 (54.2%) | 11,528 (34.7%) |
| The same, plus a generic step read off the call | 140 (2.8%) | 719 (2.2%) |
| Needs inference | 2,177 (42.9%) | 20,155 (60.6%) |
| Declarations lead elsewhere | 9 (0.2%) | 849 (2.6%) |

The first row is an upper bound under the compiler's own name binding. It does not say
the resolver could take the step.

**The largest groups.** Each count is lacking pairs of that description: what a rule for
it could place at most, not a gain, and nothing about the wrong edges it would add.
"Probed" means a small project of that shape, indexed with this build, stores no edge
(`probe/`).

| | Group | Pairs | Checked against the resolver |
|---|---|---|---|
| V1 | vscode: the receiver was set from `this._register(…)`, declared `<T>(o: T): T`. The script counts these as needing inference. 990 more were set from `….add(…)` | 5,082 | Probed with `this._register(new Emitter())`. Of 6,176 places in the source where a name is set from `_register(`, 5,112 give it `new` directly (a text count of sites, not of these pairs) |
| V2 | vscode: the call is inside a class declared in a function body, or a class expression | 1,637 | Probed |
| N1 | n8n: `this.helpers.m()` on a `this` parameter: `helpers` is a property of an object type literal behind an alias, or of an interface, typed with an intersection of interfaces | 988 | Probed for the object type literal, with one name and with an intersection. Not probed for an interface's property typed with an intersection |
| V3 | vscode: the call is in the initializer of a top-level constant that is not a function | 836 | No |
| V4 | vscode: a parent written `extends ns.X`, `ns` a namespace import (263 more have an annotation written `ns.T`) | 700 | Probed for the parent |
| N4 | n8n: through a destructured binding | 336 | Probed for `const { request } = this.helpers; request()` |
| N2 | n8n: `this` is the `this` parameter of a method of an object literal | 273 | Probed |
| N3 | n8n: `this.m()` on a `this` parameter that is a union | 224 | Not explained: the probe of that shape has its edge |

The rest of vscode's "declared" pairs is a long tail: with nothing special about where
the call sits there are 10,106, and beyond the groups above the largest hold a few
hundred each. None of the tail was checked. 751 vscode pairs are marked by the script as
ones a written rule seems to cover; about 400 of them are V4, and none was reproduced
(`findings.txt`, V6).

**What it says about the choice.** Inferred from the table, not measured:

- V1 is one rule beside the generic step of s34: the argument at the type parameter's
  position is read when it is written `new X(…)`, as a bare name is now. It is the largest
  single group on either corpus, 15% of vscode's lacking pairs before `.add`.
- N1 is the largest on n8n, 19% of its lacking pairs, and is two steps the resolver does
  not take: a member of an object type literal, and a member's type written as an
  intersection of names.
- After those two, each further group is at most 7% of its corpus's lacking pairs, and 61%
  of vscode's and 43% of n8n's are counted as needing inference whatever rules are
  written (V1 moves 5,082 of vscode's out of that count).

**Proposed, not started.** A spike for V1 and one for N1, each counting what the rule
would place and what it would place wrongly on both corpora before anything is built.
P3 stays in reserve; this run gives one more number for its cost: the script's one
vscode program needs more than 4 GB to answer for 33,251 call sites and ran in 86 s with
13 GB allowed.

## A call that returns the value it is given, written `new X(…)` (2026-10-12): spike only

**Asked.** s39's largest group is 5,082 lacking vscode pairs whose receiver was set from
`this._register(…)`, declared `<T extends IDisposable>(o: T): T`. Would reading
`C(new X(…))` as an X place them, and what would it place wrongly?

**Checked first.** `FINDINGS.md` §1 and §3: nothing on a call returning its own parameter.
s33 and s34 are the nearest: a call that returns what the class it is given *constructs*
(`get<T>(type: Ctor<T>): T`), read from an argument that is a bare name.

**Measured** (`spikes/s40-identity-call-of-new/`, the compiler over each corpus, no index).

| | vscode | nest | n8n, five projects |
|---|---|---|---|
| Sites whose receiver is set from such a call | 19,587 | 4 | 15 |
| The argument is `new X(…)` | 15,097 | 2 | 8 |
| Refused by a guard | 79 | 2 | 8 |
| No edge (accessor, property, X not a class in the corpus) | 554 | 0 | 0 |
| An edge, the compiler names the same method | 14,464 | 0 | 0 |
| An edge, the compiler names another or none | 0 | 0 | 0 |
| Lacking pairs placed at their first site | 5,373 of 33,251 (16.2%) | not scored | 0 |

4,825 of the 5,082 `this._register` pairs are placed. The script reports two wrong sites on
a fixture when its method lookup is broken on purpose, so the 0 is not the instrument's.

**What it does not say.** The gain and the 0 both rest on vscode alone; on nest and n8n the
rule is silent. Whether mast's resolver finds the callee and binds `X` as the checker does
is inferred from s34, not run. 4,127 vscode sites give the call another call
(`this._register(inst.createInstance(X))`) and are outside the rule.

**Proposed, not started.** Build it as a further stage of the member types beside s34's:
a method marked as returning the parameter at a position, and a called step whose argument
there is `new X(…)`, with the guards of the table. Then the scorecard on vscode, n8n, nest
and mast for wrong edges from mast's own name binding. The argument-is-a-call form stays
in reserve.

## Stage 6, a call that returns the value it is given, built (2026-10-12), D201 to D203 filed

**Built** as s40 proposed, test-first, beside the two generic steps (MAST_SPEC.md §10.3.1).
A declaration `f<T>(o: T): T` stores the position of `o` marked as returned as it is
(`member_types.argument` with `is_self`; no column added). A call in a chain carries an
argument written `new X(…)` as the name `X` marked constructed. A field with no annotation
set from a call on `this` is read at `this.field.m()` as that call, in the class that
declares it.

**Measured** (`spikes/s41-given-argument-built/`, the scorecard before and after, distinct
call pairs).

| | agree | wrong | lacks |
|---|---|---|---|
| vscode | 202,849 → 208,104 | 249 → 249 | 33,251 → 27,996 |
| n8n, 80 projects | 61,653 → 61,653 | 1 → 1 | 5,080 → 5,080 |
| nest | 4,084 → 4,084 | 0 → 0 | 319 → 319 |
| shapes fixture | 260 → 260 | 4 → 4 | 51 → 51 |
| mast | 1,327 → 1,344 | 0 → 0 | 42 → 42 |

5,255 vscode pairs moved from lacks to agree and none moved any other way. s40 predicted
5,373 with the compiler's name binding; the 118 between were not classified. The rule stores
81 rows on vscode and 30 on n8n, where no call site meets it. mast's 17 are the new code's
own pairs.

**Differs from the spike.** A called accessor gets its edge, as under every other receiver
rule. A field is read only in the class that declares it and only for an initializer that
starts at `this`.

**Found on the way.** D201: a function expression set to a top-level constant did not hide
an import of its own name, found by the review and fixed. D202: the gate failed twice on a
loaded machine by the runner's default 5 s limit, a different test each time; the suite now
has a limit of its own. D203, open: one nest card of four had a smaller compiler program and
three fewer reference pairs under the same corpus hash, and `compare` said nothing.

**Not pinned, not done.** Mutant X4 (`new ns.X()` taken as a name) survives: no input was
found where it changes an edge. A signature added by a module augmentation in another file
is not seen (D186, open before this). An argument that is itself a call
(`this._register(inst.createInstance(X))`, 4,127 vscode sites in s40) stays in reserve.

## Stage 7 proposed: a member typed with an intersection (2026-10-12, s42)

n8n's largest remaining group is `this.helpers.m()`: 986 lacking pairs whose declarations lead
to the compiler's target (s39's records, counted again in s42). `helpers` is declared
`A & B & … & { … }`, in an interface (112 pairs) or in an object type that is one part of a
type alias (742, and 124 more under a union `this`). The resolver reads an intersection by
its first part and stores nothing for a member written in an alias's object type
(`spikes/s42-intersection-member-types/out/probe-calls.txt`). vscode has 8 such pairs: this
is one corpus's one property, and the rule is still a general one.

The rule, not built: every part of the intersection that is one name is stored, in the order
written, up to the first part that is not one; a member written in an object type of a type
alias is typed as an interface's is; the method is the first part's that declares it. The
reference lists every declaration when two parts declare a method, so the order chooses among
right answers. 854 pairs is the upper bound for these two; a union `this` whose members type
the member differently is 124 more and a separate step. `member_types` needs a `part` column
in its key (unreleased 1.4.0, no bump).

## Stage 7, a member typed with an intersection, built (2026-10-12), D204 and D205 filed

Built as proposed above with these differences, each from the review of the first build
(`spikes/s43-intersection-member-types-built/findings.txt`): what a method of an alias's
object type returns is not stored; a name two object types of an alias declare stores
nothing; `Pick<…>` and `Omit<…>` end the parts, and as the first part store nothing (D204);
an intersection in parentheses is its parts; an awaited value is asked for a `then` on
every part (D205). Measured against the cards of f2abfd0: n8n's 80 projects 895 pairs from
lacks to agree (61,653 to 62,548), wrong 1 before and after; vscode 50 more than stage 6 by
the difference of totals, wrong 249 before and after; nest and the shapes fixture unchanged.
A union `this` whose members type the member differently stays in reserve.

## Stage 8 sized, not proposed for building yet: a call given a class by its bare name (2026-10-12, s44)

s40 held 4,127 vscode sites whose receiver comes from `this._register(…)` with a call as the
argument. s44 says what they are (`spikes/s44-class-argument-of-a-call/findings.txt`). 3,192
sites reach a call given a class by name; 2,987 of them are `createInstance`, declared
`<Ctor extends new (...args: any[]) => unknown, R extends InstanceType<Ctor>>(ctor: Ctor, …): R`
beside a first signature that takes a descriptor. The compiler types every one of the 2,987
as the class and names the predicted method at 2,774; it names another at none. The resolver
stores no edge for the form today. At least 746 of the 27,946 pairs vscode still lacks would
be placed (2.7%): 453 by reading the declared form and a function declared several ways, 293
more by reading a call as the argument of a call that returns its argument. nest and n8n
have no site of this form, so both the gain and the count of none disagreeing are vscode's.
A class whose static side fits the earlier signature's interface is a wrong edge no guard
proposed here catches; vscode has none.

Found on the way and larger: 1,301 still-lacking vscode pairs call a top-level constant set
to `x.m.bind(x)` (`export const isEqual = extUri.isEqual.bind(extUri)`), about 37 such lines
in vscode and none in n8n or nest. Not probed.

## Stage 8 built: a call of a constant bound to a method (2026-10-13)

`export const isEqual = extUri.isEqual.bind(extUri)`, called `isEqual(a, b)`: the B1 that s44
found on the way. Built test-first as a new table, `bound_constants`, read where a bare call
has no row to go to. Measured in `spikes/s45-bound-constants-built/findings.txt`: on vscode
1,423 distinct pairs go from lacking to agreeing (208,154 -> 209,577 of 236,349), none becomes
wrong, from 32 stored rows; n8n, nest, the shapes fixture and mast store no row and their
cards do not move. s44's estimate was 1,301.

Three defects were filed while building it. D208 (a value annotated with an intersection that
has an object type) was this rule's and is fixed. D206 (`new X()` where `X` is an interface
and also a constant) and D207 (a barrel that stars a class and exports a constant of its
name is read differently by a full index and an incremental one) are older, are open, and
are not sized on any corpus.

The other half of s44, the `createInstance` form (R1 to R3), is next.

## D206 and D207 fixed before the next rule (2026-10-13)

Both were left open by stage 8 and are closed in `spikes/s46-new-of-an-interface-name/`.
`new X()` is now read only where `X` is a class, on every path; the compiler finds no
`new X()` in vscode, nest, n8n cli and core or mast that makes an interface of the name, so
nothing right was given up, and no card lost an agreeing pair. D193 was the same defect and
closes with it. The names of constants are stored before types are placed, which makes a
full index agree with an incremental one where a barrel exports a constant of a starred
class's name. Neither fix had its own review pass.

## Stage 9, first part built: a call that returns `InstanceType` of the class it is given (2026-10-13)

Built as s44's R1, with R2 narrowed and R3 left (`spikes/s47-instance-type-argument-built/`).
s44's R2 trusted a named type on the signature before the form to refuse a class. A review
before the commit showed it does not: an imported alias of a constructor type, an interface
with a construct signature, `{}`, `{ name: string }` and `Record<string, any>` take every
class, and a signature after the form can take the call the form refuses (D209, eleven wrong
edges, each reproduced). The rule as committed reads the form beside other signatures only
when none of them has a parameter at the position. That is right by one file's evidence and
it leaves vscode's `createInstance` unread: all three declarations of it have a descriptor
signature first (D210). So the 453 pairs of s44 are not placed by this part.

No pair changes on n8n (80 projects, cli, core), nest or the shapes fixture, and mast gains
the 16 pairs of the new code. vscode's card, run after the commit once the machine had
memory, is unchanged pair for pair (209,577 agree, 249 wrong, 26,523 lacking).

Stage 9b, not built: ask the type of the signature before in its own file. The index holds
every class's and interface's field names (`symbols.fields`); a required field that a
class's static side does not have refuses a class. Optional fields are not marked yet. R3
comes after it.

## Stage 9b built: the other signature's type is asked in its own file (2026-10-13)

`spikes/s48-type-that-refuses-a-class-built/`. One signature beside the `InstanceType` form
may now take a named type at the class's position, and the position is stored only when
that type, in its own file, is a class or interface with a required field that no class
has of itself. That is what a class cannot be given as, so the compiler cannot have chosen
that signature. The store needed one addition, which fields are optional, and no table.

vscode: 420 pairs from lacking to agreeing, none to wrong (209,997 agree, 249 wrong, 26,103
lacking). s44 estimated 453. The other corpora do not move. A review before the commit
found the type read through `Omit<…>` and `Pick<…>` (D211), and optional members and a
twice-declared interface read wrong (D212); all are fixed and pinned. A class with a static
of the needed field's name, its own or inherited, is still read wrong and is pinned as such.

R3 is next: a call as the argument of a call that returns its argument.

## R3 built: a call given to a call that returns its argument (2026-10-13)

`spikes/s49-call-as-argument-built/`. An argument written as a call is carried as the chain
a method called on it would be placed through, and the walk goes on from what that chain
leads to. That covers s44's `this._register(this.inst.createInstance(X))` and every inner
call with a declared return type. A review found a name inside it read in the wrong scope
(D213) and a cost exponential in constants (D214); both are fixed and pinned.

n8n, nest and the shapes fixture do not move, as s44 expected. On vscode, where s44 counted
at least 293 pairs, 577 pairs move from lacking to agreeing, none becomes wrong and none that
agreed is lost (209,997 -> 210,574 agree, 249 wrong, 26,103 -> 25,526 lacking). The card was
run after the commit once the machine had memory.

