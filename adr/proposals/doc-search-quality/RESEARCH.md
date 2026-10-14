# Doc-chunk search quality: what is known, and what measuring it would take

Research note, 2026-10-14. **Not a pre-registration.** No script was run, nothing was built, no
tracked file was touched. Every figure below was derived in this session from the artifact named
beside it, unless it says "quoted". Claims carry a label: **measured** (a number I reproduced from a
primary artifact), **inferred** (read off code or spec, not run), **unknown**.

The `FINDINGS.md` check that `CLAUDE.md` requires before any registration is in section 7.

---

## 1. What has been measured about doc chunks in search

There is no experiment whose question was doc search. Four artifacts contain doc-chunk
numbers as a side effect. Each is a different corpus and a different pipeline from the one that
ships now (FTS + ranker D), so none of them is a measurement of the shipped configuration.

### 1.1 Doc share of the top-10 slots, FTS-only arm (Q1/RESERVE) - measured

`eval/q1-reserve-decomp.mjs` counts `chunk_type === 'doc'` in the final 10-slot window for arm L
(trigram FTS alone, no ranker D) at `:214`, and in arm D at `:212`. It writes them to the gate
block at `:271-272`. `LIMIT` is 10 (`:30`) and `runArm` ends in `dedupShellMethodCollisions(records, LIMIT)`
(`:145`), so these are shares of top-10 slots.

From `eval/results/q1-reserve-decomp.json` (gate blocks at lines 92-93, 310-311, 726-727):

| set | queries | arm L doc count | slots | arm L doc share | arm D doc share |
|---|---|---|---|---|---|
| kluster-normal | 11 | 27 | 110 | 24.5% (27/110, derived; assumes every window was full) | 11.8% (recorded) |
| kluster-anti | 28 | 128 | 280 | **45.7%** (128/280) | 26.1% (recorded) |
| nest-external | 20 | 4 | 200 | 2.0% (4/200) | 4.0% (recorded) |

The prose in `adr/proposals/retrieval-q1/PLAN-EXCERPT.md:850-853` ("D 26.1% vs L 45.7% (128/280
slots); nest D 4% vs L 2%") agrees with the JSON for the two rows it quotes.

What these numbers are: the pre-registered "doc-magnet" prediction (`PLAN-EXCERPT.md:748`) was that
decomposition would over-return doc chunks. It was **falsified, inverted** (`:850`): the shipped
trigram arm returned more docs than decomposition.

What they are not:

- Not the shipped pipeline. Arm L has no ranker D, and the queries are not agent queries. The
  anti set is "worded to defeat trigram FTS" (`eval/q1-final.mjs`, set table), so it is the
  worst case for FTS and the 45.7% is an upper-end figure for prose-like queries.
- Over-representation, derived: `PLAN-EXCERPT.md:639` gives 9,420 of 10,943 kluster chunks with
  an `identifier_fts` row. Docs have none (`markdown.ts:79`, `identifierRows: []`; `FINDINGS.md`
  1.4 measures the identity on 3 databases). So docs are about 1,523/10,943 = **13.9%** of the
  kluster corpus (inferred for kluster, from that identity) yet **45.7%** of arm-L slots on the anti set.
- No relevance was judged for the docs. Whether a doc in the window was useful is unrecorded.

### 1.2 The 147-call agent search log - measured, and read by no scorer

`eval/results/ab-runs/search-log.jsonl` has 147 rows (Q1/OUTCOME: 69 lexical, 78 hybrid; pre-ranker-D,
pre-vector-deletion, kluster `ab-state`, tasks whose text came from indexed `.md`). Every row records
`excluded_docs` and the pre-exclusion `ranked_keys` (written at `eval/ab-search.mjs:112-116`).

`grep -rn excluded_docs` over `eval/ eval-suite/ adr/ docs/ FINDINGS.md src/` returns only the writer,
`eval/ab-search.mjs:116`. **No scorer reads it, and it is not in `FINDINGS.md` section 1.**

Recomputed from the log:

- 1,653 doc chunks of 6,765 ranked pool slots = **24.4%**. The pool is `limit*5` (25-60, mostly 50),
  per `ab-search.mjs:84`.
- Top-10 window: keys in the first 10 `ranked_keys` that are absent from `kept_keys` = 380 of 1,470
  slots = **25.9%**; 122 of 147 calls had at least one. Lexical arm 33.8% (233/690), hybrid arm
  18.8% (147/780).
- **Upward bias.** "Not in `kept_keys`" counts doc chunks and also each task's own source document
  (`excluded_files`, 134 total), which was a `.md` file chosen because the task text was copied from
  it. The window figure is therefore an upper bound for ordinary doc crowding. The 24.4% pool figure
  counts `chunk_type === 'doc'` only and carries no such double count, but the tasks were still
  built around doc text.
- In 44 of 147 calls the agent-visible window held fewer than the 10 requested results
  after doc exclusion (`returned < 10`).

The 147 queries are real subagent queries. The same shard records that **0 of 147** reused the task's
prose wording (`PLAN-EXCERPT.md:1501`; `vector-store-deletion/PLAN-EXCERPT.md` Gap 1.2): agents
rewrite into code tokens.

### 1.3 Corpus doc share - measured

- vscode (Q1/SCALE): 1,026 of 138,440 chunks, **0.74%** (`retrieval-q1/PLAN-EXCERPT.md:1845`, quoted).
- n8n (the E1 ladder): identifier-row ratio 0.9446-0.9568 (`FINDINGS.md:346`), so markdown is
  **4.3%-5.5%** of chunks (1 minus the ratio, derived; the identity is measured on 3 databases only).
- This repo, current `.mast/graph.db` (read-only sqlite, 2026-10-14; `mast_status` reports it not
  fresh, `freshness_cause: index_version`, 91 stale paths, 88 of them deleted fixtures): 316 files,
  2,916 chunks, of which **1,155 doc chunks (39.6%) from 120 markdown files**. Doc chunks hold
  3,200,516 characters against 1,301,647 in all other chunks, so **71%** of indexed text.
  Mean doc chunk 2,771 characters, mean non-doc chunk 738.
- The "1,893 `.md` files" figure in the task brief did **not** reproduce: `git ls-files '*.md'`
  gives 126, the index holds 120, and 9,151 more sit under `integration/results/`, which
  `.mast/config.json` excludes. The figure may belong to another checkout or time. Treat it as
  **unknown** until sourced.

### 1.4 Real usage on this repo (mast telemetry) - measured, n is tiny

`metrics` in `.mast/graph.db` holds 12 `mast_search` calls from 2 sessions (2026-10-07). Recomputed
from `args_json` and `results_json`:

- 95 results returned; 47 (**49.5%**) are `.md` files.
- 7 calls had no scope. Their results are 35 of 68 (**51.5%**) docs.
- 4 calls passed `file_pattern: "src/**"` (or `src/**/*.ts`): 0 docs in 15 results.
- 1 call passed `language: "markdown"`: a multi-concept prose query ("call graph edge accuracy reference
  compiler type checker ground truth wrong edges"), 12 of 12 docs.
- Call ids 4 and 5 (`src/**`) came within seconds of unscoped ids 1-3 in the same minute. That is
  consistent with an agent seeing docs and scoping them out (**inferred**; motive is not recorded).
- No query is a natural-language question. Most are bags of code tokens and doc vocabulary.

Caveats: n = 12 calls, one repo, docs are 40% of this repo's chunks, and the agents that wrote
the queries also wrote the ADRs, so doc vocabulary leaks into the queries.

### 1.5 What has never been measured

- Doc share or doc relevance under the **shipped** pipeline (FTS + ranker D). Ranker D's measured
  strata (`eval/declex-queries.json`: 150 `s_ident`, 100 `s_prose`) were built on vscode, which is 0.74%
  docs. D's behaviour in a docs-heavy corpus is not in any artifact I found (**unknown**).
- Whether doc chunks help any question. No gold set has a doc target except `eval/gold-set.json` q19
  (1 of 28 queries; `:176-188`); `gold-set-normal-r2.json`, `gold-set-nest.json`, `ab-tasks.json` and
  `declex-queries.json` have zero `.md` targets (grep count of `file_path ... .md`).
- The Gap 5 bet. `vector-store-deletion/PLAN-EXCERPT.md:150-158` says "No Q1 stratum measured doc
  retrieval - in either direction" and "current doc-query traffic is unmeasured". ADR 003
  lists it as re-entry criterion 2 ("a product shift making prose-first retrieval load-bearing").
  `eval/results/m2-memo-review.md:59` made the same point. Nothing since has closed it.

---

## 2. Mechanics: how a doc chunk competes with a code chunk

All **inferred from code** unless marked.

1. **Doc chunks are ordinary `chunk_fts` rows.** `chunk_fts(content, symbol_name UNINDEXED,
   chunk_id UNINDEXED, file_path UNINDEXED)`, trigram tokenizer (`src/graph/db.ts:586-592`). There is
   no `chunk_type` term in the ranking and no length prior beyond FTS5 `bm25()`.
2. **The query is an OR of every token of 3+ characters** (`src/search/fts.ts:257-260`), so a
   prose query also ORs `how`, `does`, `the`, `work`. Prose chunks are long (mean 2,771 chars here
   vs 738 for code, section 1.3) and cover more of an OR-query's terms. Which effect dominates
   (BM25 length normalisation or coverage) is **unmeasured**; section 1.1 shows the net is
   corpus- and query-dependent (2% to 45.7%).
3. **Ranker D almost never fires on a doc.** It compares `LOWER(symbol_name)` to a symbol-shaped
   token, or a `.token` suffix (`src/search/declex.ts:132`). A doc's `symbol_name` is
   `file.md > A > B` (`markdown.ts:143`), which contains spaces and `>`, so the full match cannot
   happen. The suffix match can: a preamble chunk is named `README.md`, so the token `MD` reaches
   it. A read-only count on this index finds about 88 of 1,155 doc chunks whose name ends in
   `.<token>`, 86 of them preambles (SQLite string-trick query, **approximate, not independently
   verified**). An eligible token needs an uppercase letter, `_`, `$` or letter-digit adjacency
   (`declex.ts:61-68`), so `md` does not qualify but `MD` does.
4. **RRF structurally favours declarations for symbol-shaped queries.** A doc is in the FTS list
   only; a declaration named in the query is in both lists. The best FTS-only chunk scores
   1/61 = 0.01639 (`fused.ts:175`, `rrfScore`); a declaration at D rank 1 and FTS rank 5 scores
   1/61 + 1/65 = 0.03178. So prose cannot outrank an exactly-named declaration (arithmetic;
   **inferred** for the shipped config). It can outrank code that is **not** a declaration of the
   named symbol: a call site, a `block` chunk, a body that mentions the name, or the second
   same-name declaration. For queries with no symbol-shaped token, D is silent
   (`declex.ts` returns `fired: false`) and docs and code compete on BM25 alone.
5. **Prose can crowd; the reverse is also possible.** Prose crowds code on lowercase or
   conceptual queries (section 1.1, the anti set). Code can crowd docs: for a "how does X work"
   query, a declaration of a symbol called `work` anchors via D (if the token is eligible) while the
   explaining section ranks only on FTS. Not measured in either direction.
6. **Query-time controls differ in kind.**
   - `language` (`'markdown'` allowed, `mcp/tools/search.ts:19`) and `file_pattern` are
     **pre-filters** inside both rankers' candidate pools (`fused.ts:106-112`, `scope.ts`).
   - `chunk_type` (`'doc'` allowed, `search.ts:21`) is a **post-filter** applied after the pool is cut
     to `candidateLimit = limit*4` (`fused.ts:130,182,248`). `chunk_type: 'doc'` therefore returns up
     to 40 pool candidates minus the code ones, and can return fewer than `limit` docs even when
     many exist. `language: 'markdown'` is the correct doc-only query.
   - `only_exported: true` excludes docs by construction (`is_exported: false`,
     `markdown.ts:246`; spec section 10.1).
   - There is no way to say "code only" except `language` (one language at a time) or `file_pattern`.
7. **Heading-path naming is not searchable.** `symbol_name` (the heading path, `markdown.ts:143`) is
   `UNINDEXED` in `chunk_fts`. The only heading text FTS sees is the section's own heading line,
   which is the first line of its content. Ancestors and the file name are display only, and reachable
   by ranker D only through the near-impossible matches in item 3. So question (c) in the brief is,
   on today's code, a question about **presentation**, not retrieval. Measuring a retrieval effect
   needs an index variant that writes the path into `content` or a second column, which is a design
   change and needs its own proposal.
8. **A stale comment.** `markdown.ts:45` still says "docs participate in search via chunk_fts + vectors
   only"; vectors were deleted at `1522ef1`. The brief quoted this line. Harmless, but a
   comment asserting a property that is gone (defect-ledger standing rule).

---

## 3. Which questions would a doc-search measurement answer, and which matter

| | question | matters for how agents use mast? | cost to answer |
|---|---|---|---|
| (a) | Do doc chunks displace code results for code-token queries? | **Yes.** `CLAUDE.md` and `assets/skill.md:14-17` tell agents to query with code tokens. Section 1.4 shows docs filling about half of unscoped result slots on a docs-heavy repo, and agents scoping around it. Cost is slots and tokens, not just rank. | Low: needs no relevance judgments if the target is a code symbol. |
| (a') | Token cost of doc results (a doc chunk can run to `chunk_split_threshold` = 100 lines) | Yes, and `tokens_returned` is already in `metrics`. | Very low; mostly free from existing telemetry. |
| (b) | Can a natural-language "how does X work" query find the right doc section? | **Unknown, probably secondary.** 0/147 agent queries were prose (section 1.2); 12/12 here were token bags; one used `language: markdown` deliberately. It matters if docs become a product surface (the Gap 5 trigger). | High: needs a prose query set and section-level relevance. |
| (c) | Does heading-path naming help? | **Not measurable on today's code** (section 2.7). | Needs a code change first. |

(a) is the only one that bears on a decision someone could take today (a default scope, a doc
down-weight, a hint in the tool description, or nothing). (b) bears on Gap 5 / re-entry criterion 2.
(c) is a design proposal that should come out of (b), not before it.

---

## 4. What an instrument would need

### 4.1 For (a): displacement of code by docs

- **Queries.** Code-token queries with a code target. Sources, best provenance first:
  (i) real agent queries from `metrics.args_json` (provenance predates the experiment; only 12 on this
  index, so pool across the user's other mast-indexed projects if their `.mast/` databases exist, **unknown**);
  (ii) `eval/declex-queries.json` `s_ident` and `s_prose` queries (250 queries, vscode, already
  built to avoid self-retrieval; but vscode is 0.74% docs, so on its own it cannot show crowding);
  (iii) new queries generated from declarations in the docs-heavy corpora, using the existing
  derivation rules and leakage exclusions of `declex-build-queries.mjs`.
- **Relevance.** The target declaration, as in Q1: mechanical, no judge. `ab-score.mjs:3-7` records why
  mechanical grading was chosen over a blind grader.
- **Arms.** Paired, same queries, same index: (all chunks) vs (`language` = the code language). Both are
  pre-filters, so the code-only arm gets a full candidate budget. Using a post-hoc filter of the
  all-chunks list would reproduce what `ab-search.mjs` did (over-fetch `limit*5`, then drop
  docs) and does not test displacement. Call `fusedSearch` directly with
  `declaration_exact_ranker: true`: `fused.ts:26-38` says the function-level default is OFF, so a
  harness that omits it silently measures BM25 only.
- **Metrics.** Primary: window membership of the target in top-10 (recall@10), paired, per query;
  the Q1 program used NDCG@10 and recall@10 (`q1-final.mjs:33-51`, copyable, pure). Secondary: doc
  share of top-10, `tokens_returned`. Name the estimator and the clustering (queries cluster by
  corpus and by target file); `eval/e1-stats.mjs` has CR1 and wild-cluster bootstrap.
  ADR 010 section 6 applies: size the bar from the noise of the **decision rule**, not the statistic,
  before registering it.
- **Corpora.** This repo (docs 39.6% of chunks, 71% of text - the worst case, but its docs are written
  by the agents that write its code); n8n (4.3-5.5% docs, already a pinned E1 corpus); a third repo with
  real docs (unknown which). vscode adds little.

### 4.2 For (b): finding the right doc section

- **Queries.** The hard part. The Q1 program voided its first run because queries were harvested
  verbatim from documents in the corpus: arm L returned the source document as its sole hit for all
  15 normal queries and scored 0.0000 (`retrieval-q1/PLAN-EXCERPT.md:146-190`). Three gold sets each
  encoded their own answer (ADR 010 context). For doc search this risk is acute because query and target
  are the same kind of text. Options, weakest to strongest on leakage:
  - Derive questions from each section's own prose: leaks by construction. Reject.
  - Questions written by an author who sees only the heading and a one-line purpose, not the
    body, then audited for lexical overlap. There is a precedent: `ab-audit-paraphrase.mjs`,
    `ab-paraphrase-audit.json`.
  - Questions from a **different artifact that points at the section**: a `FINDINGS.md` row citing
    a shard section, a defect-ledger row citing an ADR, a commit message citing a doc. These share a
    topic but not a sentence with the target. Still partial leakage (the row was written from the
    target); needs an overlap audit.
  - Behavioural labels: an agent follows a search with a read of the section it returned. The
    harvest instrument (`eval/harvest-real-queries.mjs`) got n = 0 for chain labels against a
    target of 67 (ADR 002), so do not plan on this.
- **Relevance judgments.** By whom, and how bias is avoided:
  - **Duplicate content breaks "one right answer".** `PLAN-EXCERPT.md` shards are verbatim excerpts
    of what the ADRs summarise, and `IMPLEMENTATION_PLAN.md` is a routing stub. Several sections
    can answer one question. Gold must be a set; pool the top-k of **all** arms and judge the pool,
    or restrict to corpora without verbatim duplication.
  - Judge blind to arm, with the arm manifest sealed until scoring (the `ab-score.mjs` pattern).
    A model judge needs a human audit on a random sample (30-50 query-doc pairs, about 1-2 hours
    of the user's time, **estimate**), and the judge must not be the model that wrote the queries.
  - Do not let the section's author-agent judge its own sections.
- **Metric.** Section-level MRR@10 and recall@10 over graded sets, with a cluster-aware interval
  (queries nested in documents).
- **Corpora with meaningful docs.** This repo (but see duplication above). The grizzly arch notes at
  `$ARCH` (the user's architecture notes): 31 top-level `.md` files and 1,529
  `.md` files in the tree (counted with `find`), mostly ADRs with some very large (the
  `MIGRATION-MAP.md` is 589 KB; 010 and 021 are 201 KB and 155 KB). **I did not read them, so I do not
  know their quality, whether code sits beside them, or whether mast indexes them.** n8n has docs
  (`packages/@n8n/cli/docs/`, generated `docs/generated/*-schema/*.md`) but generated schema docs are
  poor targets for "how does X work". vscode has almost none. A doc-only corpus cannot answer (a).

### 4.3 What can be reused

| piece | state at HEAD |
|---|---|
| `fusedSearch` (`dist/search/fused.js`) | Present and shipped. The right entry point; no reimplementation, so no self-check against a copy is needed (contrast `q1-reserve-decomp.mjs:217-223`). |
| NDCG and recall functions (`q1-final.mjs:33-51`, `q1-reserve-decomp.mjs:48-65`) | Pure, copyable. |
| `e1-stats.mjs` (CR1, wild-cluster bootstrap), `e1-schedule.mjs` (`median`) | Present, shared; changing them affects every experiment (`ranker-d/EVAL.md`). |
| `declex-queries.json`, `declex-build-queries.mjs` | Reusable for code-token queries; vscode-based. |
| `ab-search.mjs`, `ab-rank-check.mjs` | **Not runnable at HEAD.** They import `dist/store/lance.js` and `dist/search/hybrid.js`; `dist/store/` has only `sqliteChunkStore.*` and `dist/search/` has no `hybrid.js` (checked by `ls`). The instruments are frozen at tag `mast-pre-vector-delete`. |
| Frozen states `base-state-r2`, `ab-state`, `base-state-nest` (`~/.cache/mast-eval/`) | Lance-era schema. ADR 019 says an index another version built is rebuilt or refused, so expect a rebuild. The kluster corpus needs the kluster repo (`eval/ASSETS.md`), which is not self-contained. |
| `eval-suite/` | The right home for a re-runnable check: writes to `eval-suite/out/`, never `eval/results/`, pinned by `suite-rule.test.mjs`. `markdown-boundaries.mjs` checks chunk **boundaries** against a reference reading; it says nothing about retrieval. |
| `eval/results-writers.mjs` | Needed only if an existing `eval/` script is re-run. A new script does not need it. I ran none. |

---

## 5. Rough cost and main risks

Estimates, **not measured**. Agent-hours are focused agent work, excluding waiting on indexing.

| stage | what | agent-hours | runs |
|---|---|---|---|
| 0 | Fold the two recomputations above into `FINDINGS.md` (new row in section 1; the doc-share result). No new data. | 1-2 | 0 |
| 1 | Spike for (a): harness around `fusedSearch`, paired arms, mast and n8n, existing + generated code-token queries. Output goes under `adr/proposals/doc-search-quality/spikes/` per the repo's spike convention (exploratory, not citable as a finding). | 4-8 | thousands of in-process queries, minutes; indexing n8n: minutes to tens of minutes |
| 2 | Pre-registered (a) with design review and results review (ADR 010 requires both) | 8-12 incl. two adversarial passes | same as above, plus a noise estimate for the decision rule |
| 3 | (b): query set authoring, overlap audit, pooled judgments, results review | 15-25 plus 1-3 h of user time for the human audit | 100-200 queries x 2-4 arms; the cost is judging, not retrieval |
| 4 | (c): index variant (heading path into FTS) plus (b) re-run | 6-10 plus a design proposal first | one more index build per corpus |

(a) alone through stage 2 is about 13-22 agent-hours with no model-driven runs. (b) is several times that
and is gated by a human decision about whether docs are a product surface.

Main risks:

1. **Self-retrieval leakage** (the Q1 v1 void, 15/15). Strongest on (b).
2. **Instrument encodes its answer.** Three prior gold sets did. Deriving queries from the thing being
   scored is the repeat offender.
3. **The harness measures the wrong configuration.** `declaration_exact_ranker` defaults OFF in
   `fusedSearch` (`fused.ts:26-38`); the config layer turns it on. Also never open `graph.db`
   with `immutable=1` (ADR 010, section 8) and run from the repo root.
4. **Representativeness.** This repo's docs are 71% of its text and written by the same agents that
   query it. The 12-call telemetry is one repo, two sessions. A result on mast alone says little
   about a normal codebase (n8n 4-5% docs, vscode 0.7%).
5. **Non-unique relevance** from verbatim duplication across shards, ADRs and the stub plan.
6. **A bar finer than the statistic resolves** (ADR 010 section 6; `FINDINGS.md` section 3). Compute
   the noise from the committed data first.
7. **Scope creep into the vector question.** A (b) result showing poor prose retrieval is
   re-entry criterion 2 for the deleted vector store (ADR 003). The registration must say whether it
   is meant to trigger that review; FINDINGS section 4 forbids reopening it without new evidence and a
   statement of what changed.
8. **Reading a comment as a fact.** Section 2.8 is one already.

---

## 6. Recommendation

**Measure (a) now, cheaply; defer (b); do not start (c).**

- **(a) now.** It is on-workload (agents use code tokens), the target is a code symbol so no human
  judge is needed, the arms differ by one pre-filter, and the data point that raises the question
  is already in hand: roughly half of unscoped results on this repo are docs (section 1.4, n = 12) and
  agents scope around them. Start with stage 0 (record the unread `excluded_docs` data) and stage 1 as a
  spike. Promote to a pre-registration only if the spike shows displacement of code targets out of the
  top 10, or a materially lower token cost with docs scoped out. If the spike shows targets are
  protected (which the RRF arithmetic in section 2.4 predicts for declaration targets), the finding
  is "no displacement of declarations; cost is slots and tokens", and the action is a tool-description
  hint, not a ranker change.
- **(b) later.** Gate it on a product decision that docs are a search surface, or on telemetry showing
  prose queries. Today 0 of 147 agent queries were prose and 1 of 12 here asked for markdown, and the
  query-set and judging problems are expensive. Gap 5 stays a documented, unmeasured bet until then.
- **(c) not now.** It cannot be measured on current code (section 2.7). If (b) shows a problem,
  then write a design proposal for indexing the heading path.

This is a recommendation about sequencing, not a claim that docs help or hurt.

---

## 7. FINDINGS check, as `CLAUDE.md` requires before a registration

Done for this note; a real registration must repeat it.

- **Section 1 (unread data).** Read. No row covers the search log's `excluded_docs` / `ranked_keys`
  (read by nothing, section 1.2) or `q1-reserve-decomp.json`'s `arm_D_doc_share` / `arm_L_doc_count`
  (quoted in prose only). Both are doc-share data that already exist. The register's method is
  name-based and coarse (its own caveat), and I grepped `excluded_docs` across `eval/`, `eval-suite/`,
  `adr/`, `docs/`, `FINDINGS.md` and `src/`; only the writer hits.
- **Section 3 (dead hypotheses).** Read. No entry concerns doc chunks. The one doc-related refutation,
  "doc-magnet prediction FALSIFIED, inverted", is in `retrieval-q1/PLAN-EXCERPT.md:850` and is **not**
  in `FINDINGS.md` (grep for `magnet`: no hit). Per `CLAUDE.md`, a refuted hypothesis belongs in
  section 3.
- **Section 4 (closed).** Q4, harvest-as-verdict-source, Q1/SCALE, IDFUSE, DECLEX and the vector deletion
  are closed. A doc-search measurement does not reopen any of them unless it is used as evidence for
  re-entry criterion 2, which a registration must say explicitly.
- **Section 2.5 (retrieval).** Has no doc row; the only doc fact in `FINDINGS.md` is the
  `identifier_fts` identity at `:346-351`.

---

## 8. What I could not determine

- Doc share and doc relevance under the shipped FTS + ranker D pipeline. No artifact has it, and I did
  not run anything.
- Whether the "1,893 `.md` files" figure belongs to this repo at any commit. I counted 126 tracked,
  120 indexed, 9,151 excluded under `integration/results/`.
- The doc-chunk count in the Q1/OUTCOME `ab-state` beyond "187 indexed `.md` files"
  (`retrieval-q1/PLAN-EXCERPT.md:1289`, quoted, not recomputed; the state is not reopened here). I also
  did not check that the 187 figure agrees with the 14,464-chunk total.
- Whether the 24.4% / 25.9% figures in section 1.2 would hold on non-leaky tasks: the tasks were
  built from `.md` text, and I cannot separate the leakage effect from ordinary crowding.
- The contents and quality of `$ARCH` (the user's architecture notes): I counted
  files and read the listing only. Whether code lives next to it, and whether mast would index it, are
  unknown.
- The doc share of n8n beyond the 4.3-5.5% range derived from an identity measured on 3 databases.
- Whether other mast-indexed projects hold enough `metrics` rows to build a real-query set. Only this
  repo's 12 calls were read.
- Whether FTS5 `bm25()` clamps negative IDF for very common trigrams (stopword tokens in an OR query).
  I did not look at the SQLite source, so item 2 of section 2 states only the structure.
- The approximate count in section 2.3 (88 reachable doc chunks) came from a SQLite string-trick query
  I did not cross-check.
- Whether the `.mast` index, flagged not fresh, differs materially from a fresh build in doc counts.
  The 88 stale paths are deleted fixtures and 3 changed files, so I expect little, but did not verify.
- Why agents scoped to `src/**` in section 1.4: inferred from timing only.
- No adversarial pass was run on this note (CLAUDE.md section 11.8). The figures were recomputed once.
  Treat as "spot-checked, not exhaustively verified".

---

## 9. Errata, 2026-10-14 (appended; sections above are unchanged)

Found while re-deriving section 1.1 and 1.2 from the primary artifacts for `FINDINGS.md` section 1.5.
Section 1.1 reproduced. Section 1.2 did not, in two places:

1. **The top-10 window figure (380/1,470 = 25.9%, 122 of 147 calls) is not a doc count.** It counts
   `ranked_keys` in the first 10 that are absent from `kept_keys`. `kept_keys` holds only `limit`
   entries, and 44 of the 147 calls asked for fewer than 10 (pool 25-40), so code keys at window
   positions beyond `limit` read as excluded. 64 of the 380 are non-`.md` keys, every one beyond its
   call's `limit` (28 calls). Counting `.md` keys directly, which equals `excluded_docs` exactly in all
   147 rows: **316/1,470 = 21.5%** of window slots, 108 of 147 calls; lexical 30.0% (207/690), hybrid
   14.0% (109/780). The "upward bias from `excluded_files`" explanation given for the gap was
   therefore not the cause.
2. **"In 44 of 147 calls the agent-visible window held fewer than the 10 requested results after doc
   exclusion" is wrong.** `returned` equals `limit` (= pool size / 5) in all 147 rows. The 44 calls
   with `returned < 10` requested fewer than 10.

The pool figure (1,653 of 6,765 = 24.4%) reproduced. Section 1.4's 12-call count (47 of 95 results are
`.md` = 49.5%) also reproduced; its other figures were not re-derived here. The spike
`spikes/s01-docs-displace-code/` (exploratory, `findings.txt`) found the section 2.4 prediction holds
as an outcome for declaration targets named in the query (0 of 1,191 queries pushed a target out of the
top 10), and that docs do displace code when the query has no declaration-name match, on the docs-heavy
corpus only, in a post-hoc set.
