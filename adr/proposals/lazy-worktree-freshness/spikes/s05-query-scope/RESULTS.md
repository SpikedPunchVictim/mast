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

## Limits

- The sample is every 25th of the 501 symbols that had a missing link, plus one known failure. Symbols that
  were right before were not checked for links the narrower repair might make wrong.
- One repository and one distance. vscode is not run.
- "Right" means equal to the catch-up with no limit, which for n8n matched a full index in s01.
- The types were put back from a copy of the old index. The product has to do it while it writes.
- Exports renamed on the way need their other names looked up too.

A run that indexed 166 files again, because the checkout had moved, was discarded. The script now refuses it.
