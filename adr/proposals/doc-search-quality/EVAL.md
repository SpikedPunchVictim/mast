# doc-search-quality — instruments

No decision has been taken here. `RESEARCH.md` is a research note (with errata in its §9), not a
pre-registration.

## s01 — do doc chunks displace code for code-token queries (`spikes/s01-docs-displace-code/`)

An exploratory spike, not confirmatory. Fresh indexes of mast, nest-ref and n8n-ref were built by `dist/` at 6065f40, with state under `$T/doc-spike/`. The raw top-10 files there are not kept.

| Instrument | What it does | Writes |
|---|---|---|
| `gen-queries.mjs` | Code-token queries from each index's declarations, seed 20261014: bare name, name + signature tokens, name + neighbour tokens. The `lc-` set is lowercase bare names, added post hoc. | `queries-*.json` |
| `extract-real-queries.mjs` | The 12 recorded `mast_search` queries in this repo's `.mast` metrics (read-only). | `queries-real-mast.json` |
| `run-arms.mjs` | `fusedSearch` from `dist/` in-process with the handler's config, asserting that ranker D is on. Arm ALL is every chunk; arm CODE is `language: 'typescript'`. | `$T/doc-spike/raw-*.jsonl` |
| `parity-check.mjs` | Checks the arm-ALL top 10 against `mast search --json`. | `parity-*.out.txt` |
| `analyze.mjs`, `emit-perquery.mjs` | Recall@10, target rank, doc share, and displacement by chunk kind; one row per query. | `analysis-*.out.txt`, `perquery-*.out.txt` |

Result: `findings.txt`. Over 1,191 queries naming a declaration, 0 targets were pushed out of the top 10 by docs (mast 46.9% docs, nest 5.0%, n8n 4.7%). On mast's 47 lowercase bare-name queries (post hoc), 2 targets were pushed out and docs held 40.2% of the top 10. Before commit, the table was recomputed from the `perquery-*` files and agreed.

## s02 — how grizzly sessions read their arch Markdown (`spikes/s02-grizzly-markdown-reads/`)

| Instrument | What it does |
|---|---|
| `extract.py` + `analyze.py` | Stream grizzly-pl and grizzly-sv session transcripts (5 sessions and their subagents), classify every tool call that reads Markdown by intent, and chain them. |
| `replay.py` | Eight lookups modelled on real ones: shell result size against `mast_search` result size on a copy of each `arch/`. |

Result: `summary.txt`. Arch reads are 5.0–10.3% (pl) and 6.1–11.3% (sv) of all tool-result chars, between the lower and upper bounds. 98% of them go through Bash and none through Grep or Glob, and 72–78% of the chars come from subagents. 34% of the chars are `sed -n` line ranges after a find. mast has no headings listing for a document. When a session wants a section, a mast hit costs about what the shell does and saves the follow-up call; for a pointer or a single value, mast has no small answer (the 8–34K vs 52–350 in `replay.out` is not like for like; see the README correction). Ranked changes: a Markdown outline tool, a size cap on doc hits, steering for the Bash path, and indexing `.agents/` with `include_dot_dirs`.

## s03 — backtest of M4 and M5 on grizzly's recorded reads (`spikes/s03-m4-m5-backtest/`)

| Instrument | What it does |
|---|---|
| `ops.py` | Parses each recorded shell chain over `arch/` into read operations (sed/head/tail ranges, greps, whole-file reads, listings). |
| `mdparse.py` | Builds the outline, sections and locate hits the proposed tools would return, from the file as of the last commit before the call. |
| `estimate.py` | Replays every fully parsed chain (927 calls, 592 chains) as the proposed tools, by class and under ten variants; `estimate.out.txt`, re-run by the coordinator as `rerun.out.txt`. |

Result: `findings.txt`. As designed, M4 and M5 return 74.6% more chars than the shell did on the replayable 26.5% of result chars, and no chain needs fewer calls (strict API −219% calls; with list arguments −40%). Sessions read a median 32-line window around a hit, and only 89 of 655 range reads match a section, so rounding to a section costs more in 321 of 331 single `sed` reads. Whole-file reads are the one gain: +54% chars, and a rule of "outline then a section only for files of 6,000 chars or more" nets 14.1% of the replayable chars. `section` taking an exact line range brings the total to +1.4%. Tokens, wall-clock and changed agent behaviour are not measured.

## M4 as built — `mast_outline` and `mast_section` (not an experiment)

The narrowed M4 (user decision 2026-10-14, after s03) uses s03's costed formats. Its checks are tests, not a spike:

| Instrument | What it pins |
|---|---|
| `src/ast/__tests__/markdown-outline.test.ts` | The outline, directory line, heading lookup, subtree and line-range text, with sizes counted by hand from the fixture. |
| `src/mcp/tools/__tests__/doc-read-tools.test.ts` | The handlers: directory walk (the indexer's own excludes), `limit`, paths outside the root by `..` and by symlink, non-Markdown, ambiguous and missing headings, bad line ranges. |
| `src/ast/extractors/__tests__/markdown.test.ts` | Unchanged and still passing after the chunker moved onto the shared `scanMarkdown`, so an outline's headings are the chunker's headings. |

No token or wall-clock saving is claimed for the shipped tools. s03's +14% is a replay estimate under its op model, and whether agents follow the 6,000-char guidance is unmeasured.
