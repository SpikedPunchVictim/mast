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
