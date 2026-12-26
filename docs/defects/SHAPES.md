# Failure shapes — `packages/mast`

Derived from `LEDGER.md` on 2026-08-18. Every shape here has **at least two real instances in this
package**; the starter shapes in `packages/mast/CLAUDE.md` were deliberately not copied across —
one that this package has never exhibited would cost attention in a review brief and return
nothing.

**How to use this file:** when reviewing a change, copy the **Ask** lines of the shapes that touch
it into the review brief. Copy the questions, not the prose, and not the whole file.

---

## S-01 — Damage that leaves the exit code alone

**Instances**: D002, D003, D012, D022, D038, D075, D080, D081, D083, D084, D085, D088, D094, D101, D104, D106, D111, D125, D127, D129, D132, D137, D227, D236, D250, D338, D376, D378, D385, D387, D388, D389. **Rung**: brief, with one instance promoted (below).

The package's own operating manual calls this the worst class most systems have, and it is the one
`mast` is structurally most exposed to: an index is a *derived* artifact, so nothing downstream can
tell "this symbol is not in the codebase" from "this file failed to index". D002 lost an entire
whale file to a rolled-back transaction and exited 0. D003 produced a different edge set on every
identical run and no signal at all. D012 ran a full check as an import side effect, which is the
same shape pointed the other way — work happening where no caller asked for it.

What makes this class survive review is that the happy path is genuinely correct, and the failure
lives in a path with no observer.

> **Ask**: when this code fails partway, what does the caller receive? Trace one concrete partial
> failure to the process exit code and to the artifact on disk. If the two disagree — the artifact
> is short and the exit code is 0 — name the check that would notice, and if there is none, say so.

### Promotion (2026-08-19)

**D022's half is promoted; the family stays a brief.** `src/__tests__/build-emit.test.ts` asserts
the build config enables neither `composite` nor `incremental`, which is what made "delete `dist/`,
run build, get nothing, exit 0" representable. That specific state is now unrepresentable without a
red test.

The general shape is **declined for promotion, deliberately**: "does this code report success while
leaving the artifact short?" is not mechanically decidable across a package — D002 was a rolled-back
transaction, D003 a nondeterministic ordering, D012 an import side effect. They share a consequence,
not a syntax. Promoting the consequence would mean an integrity assertion at every write site, which
is the per-emit-site duplication CLAUDE.md §5.6 explicitly rejects. It stays a review question.

---

## S-02 — A guard whose condition is right for the case it was written for

**Instances**: D006, D007, D019, D047, D048, D067, D073, D078, D086, D104, D105, D106, D107, D108, D109, D110, D111, D112, D115, D116, D117, D118, D119, D120, D121, D122, D123, D124, D127, D128, D130, D131, D132, D133, D137, D139, D142, D143, D144, D146, D148, D149, D150, D151, D152, D154, D156, D157, D159, D160, D162, D163, D164, D167, D166, D168, D169, D170, D171, D172, D173, D175, D177, D178, D179, D180, D181, D182, D183, D184, D185, D187, D188, D193, D194, D196, D197, D198, D199, D201, D204, D205, D206, D208, D209, D212, D213, D214, D215, D216, D217, D218, D222, D223, D226, D235, D237, D242, D243, D246, D247, D248, D255, D258, D264, D269, D274, D275, D276, D277, D279, D290, D291, D292, D309, D311, D312, D313, D314, D315, D316, D317, D318, D319, D320, D321, D322, D323, D326, D327, D328, D329, D330, D334, D335, D336, D337, D339, D356, D357, D362, D363, D368, D369, D372, D374, D377, D379, D380, D384, D390, D391, D392, D394. **Rung**: brief — declined for promotion 2026-09-01, reason below.

Not a guard in the wrong *place* — a guard whose predicate is correct for the situation its author
had in mind and silently wrong for the general one. D019's FTS guard fires on *was this file ever
indexed*, which is exactly right for cold builds and exactly wrong for the incremental path it was
credited with fixing. D007's orphan counter is correct for a schedule where each cell runs once.
D006's control-first ordering is correct for repair groups and destroyed the Latin square
everywhere else. D047's probe order is correct for an extensionless `./routes` and wrong for the
slash-terminated `./routes/`, where it hands back a sibling file instead of the directory the
author explicitly asked for. D048's `initialised` guard is correct for "no index here" and blind to
"an index for a different tree", which produces the same user confusion the guard was written to
end. D269 is D019's shape one layer down: the guard that removes a file's FTS rows fires on
*is there a `files` row*, which is right for every ordinary re-write and skips the one case where
the row is missing while the rows it must delete are not — the heal path, whose whole purpose is
that case.

All of them shipped green. In D006 every existing test exercised the half of the input space where
the guard was correct — the suite was not weak, it was *aimed* at the author's case, because the
author wrote both.

> **Ask**: state the case this condition was written for, then state the complementary case. Which
> tests cover the complement? If the answer is "none", the guard is untested exactly where it is
> most likely to be wrong.

> **Ask**: this guard is credited with fixing a problem. Is the credited fix in the same case as
> the guard's condition, or is it in the complement?

> **Ask**: does this predicate compare two counts for exact equality? Both sides move with the
> input; name the input where they differ by one for a reason that has nothing to do with the
> property being tested.

> **Ask**: this path releases, closes or deletes something it acquired earlier. What does it check
> before acting, and would that check still pass if someone else had taken the thing in the
> meantime? D274 and D275 are one mechanism in two locks — a release that reads a non-null handle
> as proof of ownership, which is precisely the case where it is wrong. It is worth asking the
> complement question of a *release* as readily as of an admission, because the handle is checked
> once, when it is taken, and never again.

> **Ask**: if this process did not remove the thing, something else will — on exit, on a signal,
> in a destructor, in a dependency's own shutdown hook. Name it, and ask whose ownership it tests.
> D276 is proper-lockfile removing every lock directory still in its registry at process exit, with
> no question of who holds the path now, so a guard placed on the release above is answered by a
> removal the guard never sees.

### Declined for promotion (2026-09-01), and the reason

**Declined.** "Is this predicate right for the general case as well as the author's?" requires
knowing what the general case *is*, which is not mechanically decidable — the same reasoning that
kept S-01 a brief. The narrow decidable sliver, an exact-equality comparison between two
input-varying counts, is real but would fire on far more correct code than incorrect, so it is
posed as the third Ask above rather than as a lint rule.

What this shape gained instead is a better **instrument**, and it is worth more than a rule.
D048's *fix* exhibited D048's own shape while being written: the first predicate,
`unindexed === walked`, passed a clean three-file fixture and did not fire on the 1822-file index
the defect came from, because one walked path coincidentally matched an indexed one. No test caught
that — re-running the finished fix against the production-scale artifact did, before the commit.

> **Ask**: this fix was verified against a fixture. Re-run it against the largest real artifact
> available and read the output. A guard tuned on a clean fixture meets its first accidental
> collision in production.

*(Housekeeping, same date: this Rung line previously read "one clause has earned promotion
(below)" and no such subsection existed under this shape — the pointer had been dangling since
2026-08-18. See LEDGER D050.)*

### The resolver's instances (2026-10-08)

Ten of the rows above, D115 to D124, are one finding repeated: a rule of the call resolver that is
right for the code it was tested on and stores a wrong edge on a shape nobody wrote a test for. An
adversarial review found all ten in one pass; the scorecard had shown 0 wrong, because the three
corpora it scores store none of them.

**Promoted in part.** `eval-suite/fixtures/resolver-shapes/` holds each shape, and
`eval-suite/baselines/shapes.json` its wrong, lacking and unjudged keys, so `compare` fails when a
change stores a new wrong edge there. Two limits: `compare` is run by hand and is not in
`pnpm gate`, and the corpus holds only shapes somebody has already found. Finding the next one
stays a review question, and the brief for it is the Ask above, put to each rule the resolver
applies by name.

---

## S-03 — A number that travelled through prose

**Instances**: D008, D017, D018, D141, D054, D270, D271, D289, D303. **Rung**: brief.

A figure enters a plan, a comment, or a summary; it is then re-quoted, reasoned from, and built on,
without anyone returning to the artifact it came from. D008's "~2 MB page cache" was wrong by 8×
and was load-bearing counter-evidence. D018's "379 ms at any corpus size" had a plausible
magnitude and a false invariance clause — the *clause*, not the number, was what made the defect
look solved. D017's register of unread data was incremented three times instead of re-derived
once, and drifted from 255 to a reported 114.

The tell is that each was *internally* consistent. Nothing inside the document contradicted them.

> **Ask**: for every number this change relies on, where was it last derived from a primary
> artifact, and by whom? Recompute one of them now. If it does not reproduce, that is the finding.

> **Ask**: does this figure carry a qualifier — "at any size", "always", "per file"? Qualifiers are
> claims too, and they are the half nobody re-checks.

### A sub-shape: the ratio whose halves never met (2026-09-03, D057)

**One instance so far** — named rather than promoted, and recorded here because the parent shape's
questions do not reach it. D057's justifying comment paired `fusedSearch` "~4 ms" (a small tree)
with `measureFreshness` "~183 ms on a 14k-file tree" and concluded a **45×** cost. Both inputs were
real, both were derived from primary artifacts, and both were separately true — so S-03's "recompute
one of them" passes. Only the *quotient* is fiction: recomputed on one corpus (this repo, 213 files)
the two are 15.3 ms and 7.6 ms, a ratio of 0.5×, inverted and wrong by ~90×.

What makes it survive is that a ratio reads as a single derived fact rather than as two measurements
plus an assumption that they are commensurable. The assumption is never written down, so it is never
checked. This is CLAUDE.md §11.6 as a defect rather than as advice.

> **Ask**: this comparison has two halves. Name the corpus, the machine, the build, and the date for
> **each**, separately. If they differ in any of those, the ratio is not a measurement — either
> re-measure both on one, or drop the ratio and argue from how each side *scales*.

---

## S-04 — A confident claim about code nobody opened

**Instances**: D004, D005, D009, D020, D039, D040, D041, D044, D046, D052, D054, D056, D058, D059, D123, D126, D131, D136, D138, D195, D211, D219, D220, D231, D238, D240, D261, D262, D263, D266, D267, D273, D280, D281, D283, D285, D287, D293, D298, D300, D301, D302, D305, D308.
**Rung**: brief, plus **two partial promotions** (2026-08-20 and 2026-09-03) recorded below.

The richest family here, and the one that produced this package's only two S0s. D009 had two
documents describing a third file's behaviour exactly backwards. D004's four call sites assumed
`LIKE` meant prefix-match. D020 read a query plan's `INDEX 0:=` as "constraint consumed" when the
same line said `SCAN`. D005 explained a wrong number as "miscomputed by hand" — an etiology that
cannot be checked and therefore ends inquiry.

These survive because the claim is stated in the register of a fact rather than a hypothesis, and
because the person best placed to check it is the person who wrote it.

> **Ask**: this comment, doc, or design asserts a behaviour of code it does not contain. Open that
> code and confirm the assertion, line by line. Include tool output — a query plan, a type, a
> schema — in "code".

> **Ask**: does the proposed explanation for this wrong value actually *reproduce* the wrong value?
> If it does not, it is a story, not a diagnosis.

> **Ask**: this check, or this doc, names a limit. Is it a property of the problem or of the approach
> that was taken? Name the approach that was tried, and the one that was not. An impossibility
> asserted from a single attempt is what licenses the weaker instrument standing in for the check —
> and a claim that something cannot be done is falsified by nothing already in the tree, so it
> survives indefinitely (D280).

### A sub-shape, and a partial promotion (2026-08-20)

D039, D040 and D041 landed the same day and are narrower than the four above: not *a claim about
code nobody opened*, but **a comment asserting a property that nothing anywhere implements**.
D039's TSDoc said a counter "exists only so the rejection is visible" and no surface printed it.
D040's said an invariant was "true for every case that reaches here" and nothing enforced it —
verified reachable-in-principle, unreached in practice over 19,186 files. D041 is ADR 015 listing
declared write-sets among the disciplines "carried over unchanged", where the key is accepted by
the validator and read by nothing.

These survive for a different reason than the parent shape: the claim is not about *distant* code,
it is adjacent to the thing it describes — the position a reviewer is least likely to check,
because proximity reads as authorship.

**Promoted in part.** The decidable half is narrow but real, and worth a test rather than a
brief: *a field documented as reaching a user surface must have a consumer outside its own
module.* D039 was visible to `grep -rn staleWriteRejections src --include='*.ts'` — two test
fixtures and nothing else — and D041 to the same grep over `integration/`. That is an AST/grep
matrix test of the kind §5.6 endorses (one file, N assertions, automatic coverage as new code
ships), and it is the shape's cheapest rung.

**The rest is declined, with the reason.** D040's half is not decidable: "this comment asserts an
invariant nothing enforces" requires understanding what the invariant *is*. The general instruction
— open the code and confirm — stays a brief, and stays first.

> **Ask**: this comment says a value is visible, reported, surfaced, or enforced. Name the line
> that does it. If the only lines naming the value are its own declaration and a test fixture, the
> property is asserted and unimplemented.

### The document that refutes itself (2026-09-03, D054)

D054 is the sub-shape aimed at user-facing prose rather than a TSDoc, and it adds one thing the
instances above do not have: **the refutation was already in the same file.** The feature
bullet at the top of `README.md` claimed the index never goes stale without the assistant
knowing; the `### mast_reindex` "Why" paragraph and the `### JIT Staleness Checks` section
both state the actual limitation correctly. (Cited by heading, not line: the line numbers
this row originally carried resolved to a blank line and an unrelated `MAST_STATE_DIR`
paragraph within a day, which is S-C happening to this file.) Nobody had to open other code to
falsify the claim — a grep for the claim's own keyword inside its own document was enough.

That is worth separating from the parent shape because it changes the cost of checking. "Open the
distant module and confirm" is a real expense and gets deferred; "grep this document for the term
it is making a claim about" costs nothing and is not in anyone's habit. Long documents accumulate
statements about the same mechanism at different times, and the newest statement is not
necessarily the one nearest the top — a summary bullet written early and never revisited outranks,
by position, the accurate paragraph added later.

> **Ask**: for each capability this document claims, grep the same document for that capability's
> name and read every other mention. If two mentions disagree, at least one is wrong and the
> summary near the top is the likelier culprit — it was written when the feature was younger.

**Promoted in part (2026-09-03), on the sub-shape's second instance.** D056 gave this sub-shape its
second instance — the signal tables in `README.md` and `assets/skill.md` promised every signal is
omitted when absent, while `src/ast/types.ts` declares `truncated` required — and the promotion
follows the standing rule rather than a judgement call. `src/mcp/__tests__/signal-docs-parity.test.ts`
derives the signal set from both documents and asserts that every name is declared in `types.ts`,
that the two tables agree with each other, and that optional-vs-required matches the carve-out the
prose makes. Verified by mutation against the pre-fix wording.

**The rest is declined, with the reason.** Whether a signal's prose *description* is accurate, and
whether a newly added field in `types.ts` is a signal at all, both require knowing what the field
means — not machine-decidable, so they stay a brief. D058 and D059 landed the same day and are
outside the promoted half for exactly that reason: one is a claim about which *tools* do something,
the other a claim about a function's *precedence*. Neither is a table. The general instruction — open
the code and confirm — stays first.

---

## S-05 — Two producers of one value, drifting apart

**Instances**: D014, D016, D023, D024, D043, D066, D072, D074, D076, D077, D079, D080, D089, D113, D122, D125, D126, D130, D133, D138, D155, D176, D190, D204, D207, D221, D224, D230, D234, D253, D254, D268, D278, D295, D296, D307, D332, D361, D366, D373, D375, D386, D393. **Rung**: **promoted in part — see below.**

The same quantity computed in two places, by two authors, drifting apart. Renamed from "two
implementations of one statistic" when D023 arrived: the value that disagreed there was a **file
path**, not a statistic — the walker spelled it from a directory entry and the resolver spelled it
from the import specifier, and nothing compared them. The family is any value two components must
agree on byte-for-byte for a join, a lookup, or a comparison to work. D016's median differed
between runner and scorer because n was even and the two disagreed about what "median" means.
D014's power calculation used a mean-based formula in an instrument whose decision rule is a
median — the identical error that had already been corrected once, in the design, without anyone
asking what else used it.

> **Ask**: is this value produced anywhere else in the package? If yes, do the two agree on every
> edge case — even n, empty input, ties, a single element, mixed case, a symlink? Name the check
> that keeps them agreeing.

> **Ask**: two components join on this value. Which one *defines* its canonical form, and what
> forces the other to that form rather than merely happening to match today?

> **Ask**: this bug was just fixed in one place. Grep for the formula, not the symbol. What else
> uses it?

### Promotion (2026-08-18)

`eval/e1-hoist-score.mjs`'s `selfCheck()` is already the executable form of this shape's first Ask:
it recomputes a prior experiment's published statistic from that experiment's raw journal and
throws unless the two match to 1e-9. It was verified to pass at delta 0 before 60 builds were
committed to it.

**That check exists for one statistic and should exist for the medians D016 caught.** The
machine-decidable half is promoted; the second Ask (grep for the formula) stays a brief, because
"the same formula, written differently" is not mechanically detectable.

### Promotion, second instance (2026-08-19)

D023's half is promoted too, by the same reasoning and in a different currency:
`src/graph/__tests__/miscased-import-edge.test.ts` indexes a fixture whose on-disk casing disagrees
with its import specifier and asserts the edge survives the whole pipeline — the walker's spelling
and the resolver's spelling are now forced into agreement by a test rather than by coincidence.

**The family is declined for promotion, and the reason is worth recording:** enumerating "every pair
of components that must agree on a value" is not mechanically decidable — a grep finds the symbol,
not the agreement. What *is* decidable is one invariant per known pair, so each instance earns its
own executable check and the family stays a brief. Two pairs are pinned; a third would justify
asking whether a general mechanism exists rather than a third bespoke test.

### The third instance arrived the next day (D024)

Running this shape's *second* Ask against D016 — which had never had it run — turned a two-site
defect into a nine-site one: nine value-median expressions across `eval/`, in three behaviours
(five agreeing, three taking the upper element, one returning `undefined` on even n). The general
mechanism is now worth building rather than a fourth bespoke test, because for THIS family the
canonical form already exists: `eval/e1-schedule.mjs` exports a `median`, and `e1-fts-score.mjs`
already imports it. The decidable rule is "no `eval/` script defines its own median", which a lint
rule or an AST test can enforce, with the one deliberate exception (`medianRun`, which selects a run
rather than a value) declared.

**Not yet built, and the blocker is named:** the nine do not agree on the *empty* sample either —
the canonical one throws, two return `null`, one returns `NaN`. Unifying is therefore a semantic
decision per call site, not a sweep, and a rushed sweep through scorers whose output is already
published is precisely D014's hazard.

> **Ask**: when a defect names two components that disagree, has anyone enumerated the *family*
> before scoping the fix to the pair in front of them? Count the implementations first; the pair you
> found is a sample, not the population.

---

## S-06 — An instrument calibrated for a different decision than the one registered

**Instances**: D011, D014, D015, D134, D135, D147. **Rung**: brief.

Distinct from S-05: here there is only one implementation and it is internally correct — it is
answering a different question than the one asked. D015 sized a sample for a *mean* when the
registered primary was a *median*, costing 8 points of power. D011 registered an *absolute*
millisecond band on a rig whose measured session drift was ±18%, so the band tested the rig as
much as the effect.

The reason these survive is that the formula is right, the arithmetic is right, and the mismatch
sits in the join between the instrument and the registration — a place neither review reads.

> **Ask**: name the estimator the decision rule uses, and name the estimator the power/threshold
> calculation assumes. Are they the same one? If not, the design is not sized for its own verdict.

> **Ask**: is this threshold absolute or scale-free? If absolute, what is the measured drift of the
> rig it will run on, and is the band wider than that drift?

---

## S-07 — Absence read as evidence

**Instances**: D001, D002, D010, D017, D045, D048, D049, D071, D079, D082, D084, D087, D090, D091, D092, D093, D095, D100, D102, D108, D112, D115, D119, D134, D135, D137, D145, D147, D174, D186, D189, D192, D203, D233, D249, D269, D272, D304, D331, D333, D341, D351, D352, D353, D354, D358, D360, D364, D367, D371, D381. **Rung**: brief.

The package's severity zero, generalised past code. D010 registered an experiment whose answer was
already committed and unread for four days — "we have no result" was actually "we did not look".
D017's register of unread data was a *sample* presented as exhaustive, which the operating manual
warns is worse than none. D002 is the same shape in the index itself: a consumer cannot distinguish
a symbol that does not exist from one whose file failed to write.

> **Ask**: this concludes something from data it did not see. Is it "not there" or "we did not
> look"? Write down which, and what happens if it is the second.

> **Ask**: this list is about to be read as complete. Enumerate the space it is drawn from *first*,
> then subtract what has been verified. What would belong here that nobody searched for?

---

## S-08 — A measurement contaminated by its own schedule

**Instances**: D006, D013, D051. **Rung**: brief, with one clause promotable (below).

The order in which arms run becomes part of what is measured. D013's micro-benchmark ran arm N
before arm H every repetition, so N warmed the cache for H, and the result was **~6× wrong** in the
direction that flattered the change. D006 is the same failure at the harness level — the driver
silently overrode the registered Latin square, which existed precisely to stop this.

Both look like results. Neither is noisy or obviously broken; they are precise and wrong.

> **Ask**: does every arm run in every position? If arm order is fixed, name what the first arm
> leaves behind for the second — cache, page cache, JIT, disk layout — and why it does not matter.

> **Ask**: does the executed schedule equal the registered schedule? Compare them directly rather
> than trusting the planner; D006 was found by watching four seconds of a live run.

D051 moved this shape out of measurement and into tooling: the contaminated schedule was the
integration gate's own `--targets` order, where the first target faults a 26321-file corpus in from
disk and every later target reads it warm. The contamination is not a wrong number there but a
wrong *verdict* — the same scenario ERRORed in position one and PASSed in position two, and the
target that decides the exit code is the one that runs first.

> **Ask**: when a fixed resource cap (timeout, memory, retry budget) decides an outcome, was it
> chosen against the *worst* position in the schedule or the typical one? Name the run that pays
> the cold cost, and check the cap against that run rather than the average.

### Promotable clause (candidate, still not written)

D051 was fixed by removing the confound rather than by promoting a rule: the corpus is now read
once before any target runs, so arm order no longer decides the verdict. That is the better fix,
and it leaves the clause below unpromoted and still worth writing.

The general Ask stays a brief — "does every arm run in every position" is not machine-decidable.
One clause is: **no step may inherit an implicit timeout.** `integration/lib/exec.mjs` supplies a
5-minute default to every command. The override exists and is used exactly once —
`lib/install.mjs` gives `npm install` 15 minutes because native addons build there — so the
mechanism is present and the omission elsewhere is a default nobody revisited, not a missing
feature. One cap chosen without reference to corpus size still governs both a 6-file fixture and a
26321-file monorepo, and a machine slower than this one can still hit it; what changed is only that
it can no longer hit it *for one target and not the others*. Requiring each project definition to
declare `timeoutMs` explicitly is enforceable at load in `lib/spec-validate.mjs`, which already
rejects unknown keys against closed vocabularies (`KNOWN_SCENARIO_KEYS`, line 16, which would
itself have to admit the key) — the same rung, the same file.

---

## S-09 — Tests that use inputs no user would produce

**Instances**: D002, D004, D023, D047, D070, D097, D098, D100, D101, D102, D103, D105, D109, D120, D121, D124, D139, D140, D144, D145, D146, D149, D153, D158, D161, D162, D165, D191, D210, D215, D216, D217, D244, D245, D256, D257, D265, D284. **Rung**: brief.

The first three S0s in this ledger share it, and D047 — filed 2026-09-01, and the first slash-terminated import specifier any fixture in this package has ever contained — is the fourth. (The ledger now holds ten S0s; the six from the 2026-08-20 bug hunt have not been assessed against this shape.) D004's four sites had tests, and not one used a path containing
an underscore or two paths differing only by case — in a package that indexes real repositories,
where `snake_case` is routine. D002's tests never used a file large enough to blow a parameter
ceiling, in a package whose stated corpus includes a 146,620-line file.

D023 is the same miss one layer up: after D004 the *range query* was tested with mixed-case paths,
but every fixture still fed it a path the resolver had spelled correctly.

The fixture is chosen to be readable, so it is small, ASCII, and lowercase — and the defect lives
exactly where real input stops being any of those.

> **Ask**: what is the largest, weirdest, and most adversarial real input this code will see in
> production? Is any test within an order of magnitude of it? Name the fixture.

> **Ask**: do the fixtures contain the characters the domain actually contains — `_`, `.`, mixed
> case, unicode, spaces? If every fixture is `a.ts`, the tests are exercising a language this
> package does not index.

---

## S-10 — The check you ran is not the check that governs

**Instances**: D021, D022, D053, D062, D065, D229, D272, D294, D306. **Rung**: **executable invariant** (promoted 2026-09-04), plus the briefs below for the part that stays a judgement. *(Added 2026-08-19.)*

A green result is reported, and it is real — it just came from a narrower instrument than the one
that decides. D021 ran `tsc --noEmit`, the first half of a `typecheck` script whose second half
(`tsc -p tsconfig.test.json`) was the half that was red, and "tsc clean" was reported from it more
than once. D022 is the environmental form: a local `pnpm build` exits 0 without emitting because a
gitignored `tsconfig.tsbuildinfo` says the project is current — a state a fresh CI checkout can
never be in, so local green and CI green mean different things.

This class is unusually well-camouflaged because nothing is *wrong* with the result. The command
succeeded, the output was read correctly, the conclusion followed from the evidence. Only the
question was smaller than the claim.

It is also the class that a defect ledger is worst at catching by itself, because the author has no
reason to look: they have a passing command in their scrollback.

> **Ask**: name the exact command the project's gate runs, character for character, and compare it
> to what you ran. A subset that passes is not the gate passing — `&&`-joined scripts and multi-config
> typechecks are where this hides.

D053 is the degenerate case: the gate ran the whole command and the command enforced nothing.
`pnpm lint` was `eslint src eval`, and no configuration block matched a `.mjs` file, so ESLint
applied zero rules and exited 0 over sixty scripts. Every symptom of a healthy lint was present —
correct command, no output, exit 0 — because a lint with no rules and a lint with nothing to
report are the same observation. It had been that way long enough for a live `ReferenceError` to
sit in the corpus-integrity gate for thirteen days (D052).

> **Ask**: does this gate enforce anything? Ask the tool what it applies to the file — ESLint's
> `--print-config`, `tsc --showConfig`, the resolved include globs — rather than inferring coverage
> from the directory named on the command line. Green over an empty rule set is the same green.

D272 is the same narrowness one level further down, and is worth separating because it arrives from
the opposite direction. Here the command was right and the rule was right; what was too small was
the **pattern the check matched**. A rule written as "no document cites a line number" was enforced
by a regex for `path.ext:1234`, and when the same citation was written as prose — `(line N)`, `ADR
021:N` — the check reported a clean tree, because a pattern that does not match is indistinguishable
from a document that is clean. This is the version that hides best: the instrument was built *for*
this defect, by the person who had just written the rule, in the file the rule names, and it was run
and seen to pass. The question to ask is not whether the check ran but what it can see.

> **Ask**: write the fact this check is meant to catch down the *other* ways a person would — in
> prose, abbreviated, in a table cell, without the file extension. Does the check still catch it? An
> allowlist entry is a decision someone made; an unmatched spelling is a blind spot nobody did.

> **Ask**: what state does your working copy hold that a fresh checkout will not — a build cache, a
> gitignored artifact, a previously-built `dist/`, an installed binary, a warm database? Which of
> your green results would change without it?

> **Ask**: was any output you concluded from truncated — `head`, `tail`, a scrolled pane? Re-read it
> whole before the conclusion ships.

**Promoted 2026-09-04, at five instances, two of them on one day.** The recurring mechanism was not
carelessness — it was that *nothing named the gate*. Contributors and agents assembled an
approximation from memory (`npx tsc --noEmit` for a two-command `typecheck`, `eslint src eval` for a
three-directory `lint`), got a real green from a narrower instrument, and reported it as the gate
passing. D021 and D065 are that same mistake on the same script, months apart.

Two things now exist where prose used to:

1. **`pnpm gate`** — `pnpm typecheck && pnpm lint && pnpm build && pnpm test`, the release
   workflow's four gate steps in the release workflow's order. "Run the gate" has one referent.
2. **`src/__tests__/gate-parity.test.ts`** — the script and the two workflows are two producers of
   one value (S-05), so the script alone would just relocate the drift. This asserts the `gate`
   chain equals the ordered `pnpm` steps of *both* `release.yml` and `ci.yml`, with `install` and
   `publish` the only exclusions. Mutation-verified in both directions: a CI step not mirrored in
   `gate` turns one red, a reordered `gate` turns two red. It also asserts it found at least four
   steps, because a regex matching nothing would compare `[]` to `[]` and pass — D053's shape,
   rebuilt inside the guard against D053.

What is **not** promoted, and stays a brief: the three Asks above about a gate that enforces
nothing, working-copy state a fresh checkout lacks, and truncated output. Those are judgements about
whether an instrument means what you think, and no script decides them. The promotion covers only
the mechanical half — that local and CI run the same list.

---

## S-11 — One message for two causes that demand opposite responses

**Instances**: D061, D063, D225, D228, D232, D239, D241, D251, D252, D259, D260, D297, D382. **Rung**: brief, with one clause promotable (below). *(Added 2026-09-04.)*

A signal is emitted faithfully and read correctly, and still tells the reader nothing, because more
than one state produces it and those states call for opposite actions. D061 is the silent form:
`mast serve` wrote nothing when the watcher came up, and nothing while it had not come up yet, and
nothing when it had failed to start — three states, one observation, and the only one that spoke was
the EMFILE degradation. D063 is the noisy form: a harness cap expiring produced the same
`failed to run ... ETIMEDOUT` as any other launch failure, so "the command hung" and "the cap is
below what this machine costs" were the same string. The second cost two investigations that both
opened by suspecting a regression; the true answer was a 9.4× swing in machine load, and the number
that would have settled it — elapsed against cap — was available at the throw site and not printed.

What makes this class survive review is that the message is *accurate*. Nothing in it is false. It
is under-determined, which reads as terseness rather than as a defect, and the author knows which
cause they had in mind when they wrote it, so it never looks ambiguous to the one person reviewing.

The fix is never to guess the cause. It is to print the fact that separates them, and — where the
emitter genuinely cannot know — to say so, which is strictly more useful than a confident guess.

> **Ask**: how many distinct states produce this exact output? If more than one, do they call for
> different actions from the reader? Name the fact that distinguishes them and check it is in the
> message — and if the emitter cannot know which state it is in, check that it says that rather
> than implying the likelier one.

> **Ask**: what does *silence* mean here? Enumerate every state in which this code emits nothing.
> If "working", "not started yet", and "failed" are among them, silence is not a signal.

**D265 is this shape one layer out, and worth naming for that reason.** The pair collapsed
there was not two causes the emitter could not tell apart — it held the HTTP status in its
hand and discarded it, then printed the reading it had no evidence for ("could not reach the
registry") in preference to the one it could have evidenced. So the first thing to check when
this shape is found is not the wording: it is whether the separating fact was already available
at the emit site and thrown away before the message was built.

**Promotion**: declined as a whole on 2026-09-04 — "does this message determine its cause" is a
judgement, not a decidable property, and a lint rule over error strings would be noise. The
machine-decidable clause is narrower and is promoted: **a long-running subsystem must emit on its
success path if it emits on any failure path.** D061's watcher violated exactly that and is now
pinned by a test asserting readiness fires. Applied to new subsystems, it is checkable by reading
one file.

## S-12 — A test's time limit that claims a speed nobody meant

**Instances**: D064, D200, D202, D286, D345, D359. **Rung**: the default limits are set for the suite (`testTimeout` and `hookTimeout` in `vitest.config.ts`); a wait written into a test stays a brief.

A test of "this ends up right" also fails when it is slow, by a limit its author did not choose:
the runner's default, or a wait written for an idle machine. It passes every time it is run alone
and when it was written, so the first failure arrives in someone else's commit and is answered by
running the gate again. D064 bounded a watcher event at 10 s; D200 put 32 index passes under the
default 5 s.

> **Ask**: how long does this test take alone, and what limit is it under? If the work grows with
> a list of steps, or waits on another process, and the limit is the default, name the load under
> which it fails.

**Promotion**: declined on 2026-10-12. The decidable part would be a check that fails when a test
takes more than a share of its limit, and on a machine that is sometimes loaded that check is the
flake it is meant to prevent. It stays a brief.

Taken up in part the same day (D202): two more tests failed by the default in the next two gate
runs, a different one each time, so the default itself was replaced with a limit chosen for the
suite. The check described above is still declined.

## S-13 — One directory, two spellings, compared as strings

**Instances**: D279, D282, D310, D365, D383. **Rung**: brief — promotion of the decidable half described below.

A symlink makes two strings for one directory, and both are correct: the one a user configured, and
the one anything that calls `realpath` will answer with. Every check that decides *inside or outside*,
*same or different*, *prefix or not* is a string comparison, so it is a comparison of spellings unless
both sides were put in one spelling first — and the two sides usually arrive from different producers.
D282's two sides were a project root from the config and an event path from a native watcher, which
canonicalises; D279's were a worktree root that existed and a state directory that did not yet, so
`realpathSync` failed on one of them and the fallback left it unresolved. D310's were a `--root` given
as the user spelled it and a file name the compiler answers with its real path, so every file reached
through a symlinked package was read as "outside the corpus". Both defects looked like a
missing guard and were in fact a guard whose two inputs were never the same kind of address.

What keeps this shape alive is that the code is *correct* at every site where both sides come from one
producer — which is almost all of them, and every test. The mismatch only appears when a new producer
is introduced: a second backend, a subprocess, a config read from a different layer, a path that does
not exist yet.

> **Ask**: list every comparison in this change that decides something from two paths. For each, name
> the producer of each side. Where the two can differ — a config versus an event stream, a path that
> exists versus one that does not yet, this process versus another — which spelling does this code
> assume, and what happens on the other? Then: does any test build an input whose spelling the code
> itself would replace?

**Promotion**: the decidable half is a fixture rule rather than a production invariant — a test that
builds a project root from `mkdtemp` hands the code a path its own canonicaliser will replace, and
`tempProjectDir` in `indexer/__tests__/watcher.test.ts` is that rule written once. It is not promoted
to a check yet because the shape's instances are all in the *production* call sites, and "canonicalise
before comparing" has no machine-decidable statement at the level of a whole file; each fix so far has
been to stop having two spellings in the comparison rather than to tolerate both.

---

## S-14 — An edit that leaves a copy of the text it replaced

**Instances**: D288, D299. **Rung**: brief — a candidate shape on its first instance.

When a paragraph is rewritten, the hunk that adds the new sentence can leave a fragment of the old
one behind, and the result still parses as prose: the orphan reads as an emphasis or a summary line
rather than as debris. The diff is where it would be obvious, but a diff reviewed for its *claim* is
read for the changed lines, not as the paragraph they joined. D288's orphan was the second half of a
sentence that had already completed one line above it, and it outlived the reviews that checked the
regex it describes.

> **Ask**: for every comment, doc paragraph or message this change rewrote, read the passage end to
> end as a reader would, not the changed lines alone. Does every line advance exactly one sentence,
> or is one a leftover from the version before?

**Not promoted, and why**: the decidable half — a comment line whose text recurs within one line of
itself — was scanned over the 194 files of the release diff and found five legitimate adjacent pairs
for the one defect (D288). A check at that sensitivity would need a prose model to separate
`schema_version` from `index_schema_version`, so it stays a review question.

---

## S-15 — Two reads of one thing, compared as if they were one object

**Instances**: D324 (two sites), D342, D350. **Rung**: test, for the extractor.

A library that wraps native or remote data can return a new wrapper for a thing it has already
handed out. `===` on two wrappers then asks "is this the same read?", not "is this the same thing?".
It is nearly always true in a test, because a test is small and nothing has been collected, evicted
or re-fetched yet. In production the answer depends on memory pressure, so the same input gives two
outputs and neither run reports anything.

> **Ask**: for every `===`, `Set` or `Map` key over an object this code did not construct, who
> guarantees that the same thing always comes back as the same object? If the answer is a cache,
> what happens after it evicts?

**Promoted for the extractor**: since T-21 it reads a copy of the tree in plain objects
(`src/ast/syntax-tree.ts`), where a node is one object for as long as its tree lives, so the state
cannot arise. `src/ast/__tests__/syntax-tree.test.ts` pins that. The question stands for every other
library that wraps what it hands out.

---

## S-16 — A question about the whole, asked again for every part

**Instances**: D325, D370. **Rung**: brief. D370 is a second instance and is not promoted: whether one answer may stand for
the rest is a judgement.

A helper answers something about a file, a scope or a project by walking it, and is called once per
call site, row or name. Each addition is correct, passes its tests and costs nothing on a fixture, so
review sees no defect. The cost is a product of two sizes, and it shows only on an input where both
are large. Several such helpers added over a release look like general slowness, not like one cause.

> **Ask**: how many times is this called for one file, and how much does one call read? If both grow
> with the input, where is the answer kept?

---

## S-17 — A decision that outlives the lock it was made under

**Instances**: D346, D348, D349. **Rung**: brief.

A long run takes its lock for one step at a time, so that others get their turn. Each step is safe. What
the run learned in one step and acts on in a later one is not: that no index is finished, that a
class has no parent, that a file needs nothing more. In between, another process has changed it. Every
test with one process passes, and with two the outcome depends on timing.

> **Ask**: list what this run read before it last gave up the lock and still relies on. For each, what
> happens if another process changed it in the gap, and does the run look again?
