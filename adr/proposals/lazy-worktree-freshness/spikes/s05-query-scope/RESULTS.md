# s05: can the query decide which files to resolve?

Asked by the user on 2026-12-22. n8n, a worktree 50 commits back, starting from the index of the newer
commit. The machine was in ordinary use, so times are single readings and vary.

| Question | Result | Output |
|---|---|---|
| Does a file with a link to `X` contain the name `X`? | All but 8 of 51,367 links on n8n and 18 of 239,933 on vscode. The exceptions looked at are renamed or default exports and barrels | `name-in-file-*.out.txt` |
| How long until the changed files are indexed, with no time for repairs? | 13.5 s: 251 indexed, 1,748 left waiting. 1,013 links missing, none wrong | `query-scope-n8n.out.txt` |
| How many waiting files name a symbol that is called from another file? | Median 1, p90 27, p99 497, all 1,748 at worst (10,519 symbols) | same |
| Resolve only the waiting files that name `X`: are its callers right? | 19 of 21. Both failures read a type whose stored row was lost | `resolve-named-n8n.out.txt` |
| Also resolve the 335 waiting files that lost a stored type? | 5 of 5, but about 18 s each | `resolve-named-types-n8n.out.txt` |
| Instead put the 567 lost types back by path and name, unparsed, and resolve re-written files that name `X` again? | **22 of 22**, both failures included. Median 0.87 s, worst 25.4 s for `CredentialsService.delete` (563 files) | `resolve-named-repoint-n8n.out.txt` |

The times in the last three rows leave out the walk (about 0.5 to 1.5 s here) and putting the types back
(about 0.3 to 1 s, done once per catch-up).

## With the fix in the product (T-5f, D326), same day

A first form kept the stored types only. n8n was then right, and vscode was not: 412 of 6,158 missing links were
in files not on the waiting list, all calls to inherited members, because the parents classes name were lost the
same way. The figures below are with both kept. No types are put back by the script, and only the waiting files
that name `X` are resolved. Every link in the graph is compared after each question.

| | n8n | vscode |
|---|---|---|
| Changed files indexed, no time for repairs | 251 files, 15.7 s (13.5 s before this change; single runs) | 108 files, 35.6 s |
| Links missing then; of these, outside a waiting file that names the symbol | 993; **0 outside** | 5,412; **0 outside** |
| Symbols asked about, callers right | **40 of 40**, 20 of them right beforehand | **31 of 31**, none of them right beforehand |
| Links that were right and became wrong | 0 | 0 |
| Time without the walk | median 0.32 s, max 4.4 s | up to 30 files, three runs at once: medians 5.6 to 7.7 s; one run at a time: 0.7 to 43 s |
| Waiting files that name a symbol called from another file | median 1, p90 27 | median 2, p90 154, p99 1,168 |

The full n8n catch-up gives the same graph as before the change: 470,635 lines, 0 missing, 0 extra. It took
46.9 s, resolving 1,826 files again instead of 1,964.

Outputs: `t5f-*.out.txt`. The vscode reference is a full catch-up made before the change (435 s under load).

## Limits

The first four are about the simulated runs above the previous heading; the vscode ones were run later.


- The sample is every 25th of the 501 symbols that had a missing link, plus one known failure. Symbols that
  were right before were not checked for links the narrower repair might make wrong.
- One repository and one distance. vscode is not run.
- "Right" means equal to the catch-up with no limit, which for n8n matched a full index in s01.
- The types were put back from a copy of the old index. The product has to do it while it writes.
- Exports renamed on the way need their other names looked up too.

A run that indexed 166 files again, because the checkout had moved, was discarded. The script now refuses it.
