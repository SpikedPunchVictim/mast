s02: how grizzly's Claude sessions read their arch/ Markdown, and what mast captures of it. 2026-10-14.
Asked by the user: do mast's Markdown chunks hold what grizzly-pl (whoopes/pl-1) and grizzly-sv
sessions look for with sed/awk/grep, and where are the gaps, ranked by tokens and calls saved.

FILES
  extract.py   streams Claude Code transcripts (paths as arguments) into one row per tool call
               touching .md: tool, command (first 300 chars), intent class, result chars. Raw rows
               (calls.jsonl, 13,223 rows, 9.8 MB) are NOT committed: they hold another project's
               command text. They are in $T/grizzly-md/ for this session only.
  analyze.py   intent classes, chains, totals -> analysis.out
  replay.py    eight hand-built lookups, shell vs mast_search result size -> replay.out
  summary.txt  the full report: totals, intent table, chains, gap table, ranked mast changes, caveats.
  calls.jsonl.totals.json  per-project totals over all tool calls.
  Paths: $T scratch, $PROJECTS ~/.claude/projects, $GRIZZLY ~/projects/grizzly.

RE-DERIVED BY THE SESSION FROM calls.jsonl (not copied from the agent's report)
  arch reads (Bash/Read, plan CLI and writes excluded): pl 2,616 calls, 9,703,670 chars; sv 2,257,
  7,801,017. Subagent share of those chars: pl 78.1%, sv 71.6%. Intent shares reproduce
  (line_range 31.2% of all arch-scoped chars = 34.0% of the reads subset). The replay sizes in
  replay.out were not re-run.

An earlier draft of the gap analysis (gap.txt, gap2.txt) gave different subagent and worktree shares;
it was dropped, and summary.txt is the final version.
