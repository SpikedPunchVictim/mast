# s07 — asking `mast_callers` while links are waiting, on vscode (T-5c)

2026-12-23, `ask.mjs`, output in `ask-vscode.out.txt`. The index was built, then moved back 50
commits with every link left waiting: 2,099 files. 38 symbols were asked about, half with a link
missing and half without, each from its own copy of that index. The right answer is the same
question asked of the caught-up index.

| | Questions |
|---|---|
| Right | 29 |
| Right, and said files were still waiting | 4 |
| Short, and said so | 5 |
| Wrong or short, without saying so | **0** |

Median 2.4 s, 90th percentile 5.8 s, slowest 8.0 s. The 0.7 s allowed for resolving waiting files
is checked between batches, so one batch always finishes: a symbol with nothing waiting answers in
0.17 s, and most others take 1.7 to 3 s. This is the time while links are waiting, not the usual one.

Not measured: whether smaller batches would keep closer to 0.7 s without losing right answers.
