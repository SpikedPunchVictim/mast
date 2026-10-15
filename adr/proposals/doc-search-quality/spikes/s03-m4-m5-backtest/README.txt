s03 - backtest of the proposed M4 (outline/section) and M5 (locate) against grizzly's recorded arch reads, 2026-10-14.

Run:  python3 -I estimate.py CALLS_JSONL GRIZZLY_PL_REPO GRIZZLY_SV_REPO   (with GIT_OPTIONAL_LOCKS=0; read-only)
  CALLS_JSONL is s02's calls.jsonl, which holds session content and was not committed (s02's README says where it is kept).
  estimate.out.txt  the agent's run.   rerun.out.txt  the coordinator's independent re-run (its two "repo" lines, HEADs only, dropped).
  The two agree on the headline; they differ by about 470 of 8.09M counterfactual chars, from two more file loads falling
  back to grizzly-pl's working tree, which moved between the runs.
findings.txt is the agent's analysis; the labels measured / inferred / unmeasured are its own.

Headline (measured on the 927 replayable calls, 19.0% of calls, 26.5% of result chars): as designed, mast returns 74.6% MORE
chars than the shell did, and 0 of 592 chains need fewer calls. Whole-file reads are the only class that gains (+54% chars,
assuming one median section is needed after the outline). Not measured: the other 74% of chars, tokens, wall-clock, and how
agents would behave given the tools.
