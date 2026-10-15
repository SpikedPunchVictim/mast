s01 - M8 spike: would a Bash PreToolUse nudge toward mast save result chars / calls / time? Replay of grizzly's recorded Bash calls. 2026-10-15.
Tracker item M8 (adr/proposals/release-0.5.0/TRACKER.md). Verdict and numbers: findings.txt. Registered before measuring: PREREGISTRATION.txt.

FILES
  PREREGISTRATION.txt  questions, matcher rule, kill criteria K1-K4, what was expected to be unmeasurable.
  extract_bash.py      streams transcripts -> one row per Bash call (full command, result chars, timestamps, cwd, next call).
  matcher.py           the proposed matcher: class_a (recursive identifier grep/rg over code), class_b (cat of a .md).
  count.py             Q1/Q5: counts, char shares, result latency -> count.out
  shape.py             distribution of the matched calls -> shape.out
  replay.py            class (a) replay on clones: shell recorded vs mast_search / mast_callers, next-call test -> scratch rows
  analyze_replay.py    aggregates of the replay rows -> replay.out
  count.out shape.out replay.out   the aggregate outputs quoted in findings.txt (no command text, no raw rows).
NOT COMMITTED (s02 rule): bash.jsonl (110,149 rows), matched.jsonl, replay.jsonl hold another project's command text.
They were in $T/m8/ for this session only. The 40-call false-fire read was done by eye on matched.jsonl; only its count is recorded.

RERUN  (all read-only on the grizzly repos; mast state lives under $T/m8, never in a grizzly repo; use GIT_OPTIONAL_LOCKS=0)
  T=<scratch>/m8 ; PROJECTS=~/.claude/projects ; GRIZZLY=~/projects/grizzly ; MAST=<a built mast>/dist/cli/index.js
  python3 -I extract_bash.py $T/bash.jsonl grizzly-pl=$PROJECTS/<dir of grizzly-pl> ...   (all six grizzly dirs; label = repo name)
  python3 -I count.py  $T/bash.jsonl $T/matched.jsonl
  python3 -I shape.py  $T/matched.jsonl
  for x in pl sv exp wip: git clone $GRIZZLY/grizzly-$x $T/clone-$x
  GIT_OPTIONAL_LOCKS=0 python3 -I replay.py $T/matched.jsonl $T $MAST 150 $T/replay.jsonl     (~90 minutes: it re-indexes the clone at each sampled call's commit)
  python3 -I analyze_replay.py $T/replay.jsonl
  The mast build used: the r1-after worktree build (the tracker's 0.5.0 candidate), not the main dist/.
