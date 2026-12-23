# s09 — could some questions be answered before linking?

2026-12-23. `tables.mjs` calls the tools on an index of this repository and records the tables their
SQL names (`tables.out.txt`).

`mast_search`, `mast_project_skeleton` and `mast_exports` name neither `edges` nor any table the
linking step fills. `mast_callers`, `mast_implementors` and `mast_rename_impact` read `edges`.
`mast_signature` reads `reexport_aliases`, so it is left with those until its writer is checked.
`mast_outline`, `mast_section` and `mast_efficiency` were not called.

A statement is recorded when it is compiled, so one compiled for an earlier tool would be missing
from a later one. The three named above ran first.

**Estimated, not measured**: taking `edges` and `finalise` from the three undisturbed n8n runs in
`../s08-many-worktrees/cache-ab.out.txt` and adding the copy leaves 9.5, 10.7 and 9.8 s, against the
limit of 10 s. Borderline, so writing has to get faster as well.

## Built, and measured on n8n

`../s08-many-worktrees/accept.mjs`, worktrees 50 commits back, first question `mast_search`, load 21
to 29 from other programs:

| | First questions | CPU of the server during each |
|---|---|---|
| 3 worktrees (`accept-n8n-3.out.txt`) | all 3 refused after 10 s | 8.7 to 12.0 s |
| 2 worktrees (`accept-n8n-2.out.txt`) | both refused after 10 s | 9.6, 12.8 s |

**The limit is not met.** The estimate above was for load 15 and this is not a quiet machine, so the
estimate is neither confirmed nor refuted; walking, parsing and writing alone can outlast 10 s.

In the 3-worktree run one search after an edit came back empty. The script did not print whether it
was warned about; it took 10,331 ms, which is what a wait that ran out takes. The script now tells
the cases apart. In the 2-worktree run: 0 silently wrong, 1 wrong with its warning, 1 refused, of 4.
