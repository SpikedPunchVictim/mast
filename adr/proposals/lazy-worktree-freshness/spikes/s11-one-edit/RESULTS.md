# s11 — a question after one edited file, on n8n (T-9)

2026-12-23. Limit: under 1 s. Other programs were running throughout, load averages 5 to 19.

## Where the time went (`one-edit.mjs`, `slow-calls.mjs`)

Two costs stood out, and neither was indexing the edited file, which took under 50 ms:

1. **Each symbol-like word of a search scanned every chunk row**, source text included. 48 ms with
   the pages in memory; 626 and 923 ms in two of the five edits traced, 1.2 and 1.5 s on a copied file.
2. **The tree was walked twice**, to see whether anything changed and again by the index run.

## The index for names (`index-shape.mjs`)

74,640 chunks, one word, 1,064 matching rows, the same rows from each:

| | First read | Median | Size |
|---|---|---|---|
| No index | 1,206 ms | 52 ms | |
| On the name, matched rows fetched by row id | 17 ms | 13 ms | 2.4 MB |
| Covering every column read | 17 ms | 13 ms | 14.0 MB |

An index on the name alone changes nothing unless the query asks for the row ids first: SQLite
keeps scanning the table. Taken: the second row (commit a122bb7).

## One walk (`one-walk-n8n.out.txt`, commit 916149f)

Six edits, two alternating runs each, bringing the index up to date and then searching:

| | Median | Slowest |
|---|---|---|
| Two walks | about 0.65 s | 0.92 s |
| One walk | about 0.41 s | 0.57 s |

## Through the server (`server-edits.mjs`)

`mast serve --no-watch`, two worktrees 50 commits back, prepared first (62 s until no file waited),
ten edits each:

| | Median | Slowest | Over 1 s |
|---|---|---|---|
| `mast_search` | 668 ms | 1,224 ms | 1 of 10 |
| `mast_callers` | 712 ms | 816 ms | 0 of 10 |

0 of 20 silently wrong, 0 refused or warned. The first questions took 420 to 760 ms.

## Not covered

A file imported by thousands of others: one edit of `packages/workflow/src/interfaces.ts` took
1.1 s before a search could start, before the second walk was removed. It was not measured again.
On vscode, with two walks, five edits took 0.55 to 1.10 s.
