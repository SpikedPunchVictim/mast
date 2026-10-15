#!/usr/bin/env python3
"""usage: python3 -I analyze_replay.py REPLAY_JSONL  -> aggregates only (no command text)."""
import json, sys, statistics as st
rows = [json.loads(l) for l in open(sys.argv[1])]
ok = [r for r in rows if 'mast_search' in r and r['shell_recorded'] is not None]
print('sampled', len(rows), 'replayed', len(ok), 'skipped', len(rows) - len(ok))
def stats(name, xs):
    print(f'{name:28} total={sum(xs):9} median={st.median(xs):9.1f} mean={st.mean(xs):9.1f}')
sh = [r['shell_recorded'] for r in ok]; ms = [r['mast_search'] for r in ok]
stats('shell recorded', sh); stats('mast_search (default)', ms)
print('mast smaller than shell:', sum(m < s for m, s in zip(ms, sh)), 'of', len(ok), '; ratio of totals', round(sum(ms) / sum(sh), 2))
rt = [(r['rerun'], r['mast_search']) for r in ok if r.get('rerun')]
print('re-run (clone, raw) n=', len(rt), 'total', sum(a for a, _ in rt), 'vs mast', sum(b for _, b in rt), '; mast smaller in', sum(b < a for a, b in rt))
cs = [r for r in ok if 'mast_callers' in r]
print('single-token calls with mast_callers n=', len(cs))
stats('  shell', [r['shell_recorded'] for r in cs]); stats('  mast_callers', [r['mast_callers'] for r in cs])
print('  callers smaller than shell:', sum(r['mast_callers'] < r['shell_recorded'] for r in cs))
print('  oracle min(search,callers) vs shell total:', sum(min(r['mast_search'], r['mast_callers']) for r in cs), sum(r['shell_recorded'] for r in cs))
print('  endparen calls:', sum(r['endparen'] for r in cs))
det = [r for r in ok if r['served'] is not None]
print('need test: determined', len(det), 'served', sum(r['served'] for r in det), 'undetermined', len(ok) - len(det))
tp = [r for r in ok if r['top_in_mast'] is not None]
print('shell top-hit file in mast top-10 files:', sum(r['top_in_mast'] for r in tp), 'of', len(tp), '; any hit file in mast:', sum(r['any_hit_in_mast'] for r in tp))
print('zero-hit re-runs (shell result unreproduced at clone):', sum(r['n_hit_files'] == 0 for r in ok))
print('calls: shell 1 per fire; mast 1 (search) per fire; follow-up after mast must still open files: unmeasured')
print('by shell size bucket (n, shell sum, mast sum, mast smaller):')
for lo, hi in ((0, 500), (500, 1500), (1500, 4000), (4000, 10**9)):
    g = [r for r in ok if lo <= r['shell_recorded'] < hi]
    print(f'  [{lo},{hi}) n={len(g)} shell={sum(r["shell_recorded"] for r in g)} mast={sum(r["mast_search"] for r in g)} smaller={sum(r["mast_search"] < r["shell_recorded"] for r in g)}')
