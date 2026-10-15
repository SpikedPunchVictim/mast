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

CORRECTION, 2026-10-14 (the same day, after the user asked why the gap was so large)
  The replay's "mast 8-34K vs shell 52-350" does not compare like with like. replay.py runs the shell
  side through bash in a Python subprocess, so rtk condensed nothing there. Re-run read-only on
  $GRIZZLY/grizzly-sv:
    S4  grep -rl "^status: ready"  -> 1 file, a design doc that mentions the phrase, not a list of
        tasks. mast's side was an FTS query for "status ready", which cannot anchor `^status:`.
        A different question: invalid.
    S8  grep -n "^| D"  -> 2 table header rows ("| Date | Doc | ..."), no decision row. mast's side
        was a vague query. Invalid.
    S2  3 matching lines, clipped (347 chars): a pointer that a session then follows with sed -n.
    S3, S6  head -12 (front matter) and ls (id to path): complete answers, cheaper than mast by
        design.
  Valid comparisons, where the session wants a section's content: S1 shell 4,892 vs mast 4,014, and
  S7 shell 2,275 vs mast 1,983. There mast is the same size or smaller, and saves the follow-up
  call. What the replay does show: mast has no small answer for a pointer or a single-value lookup.
  That is M5's case. M5 does not rest on mast being many times larger than the shell.
  rtk does affect the transcript totals: result chars are what sessions received after any
  condensing, so the raw output the commands produced was larger.
