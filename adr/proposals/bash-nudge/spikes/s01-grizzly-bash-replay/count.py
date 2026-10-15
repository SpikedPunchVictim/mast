#!/usr/bin/env python3
"""usage: python3 -I count.py BASH_JSONL OUT_MATCHED_JSONL  -> aggregate table on stdout (Q1, Q5)."""
import json, sys, os, statistics as st
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from matcher import class_a, class_b

def secs(a, b):
    try: return (datetime.fromisoformat(b.replace('Z', '+00:00')) - datetime.fromisoformat(a.replace('Z', '+00:00'))).total_seconds()
    except Exception: return None

def med(x): return st.median(x) if x else None
tot = {'calls': 0, 'chars': 0, 'nores': 0}
per = {}
cls = {k: {'n': 0, 'chars': 0, 'ch': [], 'dt': []} for k in ('a_strict', 'a_loose', 'b_all', 'b_ge6k', 'all')}
with open(sys.argv[1]) as f, open(sys.argv[2], 'w') as fo:
    for line in f:
        r = json.loads(line); c = r['chars']
        tot['calls'] += 1
        if c is None: tot['nores'] += 1; c = 0
        tot['chars'] += c
        p = per.setdefault(r['project'], [0, 0]); p[0] += 1; p[1] += c
        d = secs(r['ts_use'], r['ts_res']) if r['ts_res'] else None
        def add(k):
            cls[k]['n'] += 1; cls[k]['chars'] += c; cls[k]['ch'].append(c)
            if d is not None: cls[k]['dt'].append(d)
        add('all')
        a = class_a(r['cmd']); al = class_a(r['cmd'], True); b = class_b(r['cmd'])
        if al: add('a_loose')
        if a: add('a_strict')
        if b:
            add('b_all')
            if c >= 6000: add('b_ge6k')
        if a or (b and c >= 6000):
            r['cls'] = 'a' if a else 'b'
            r['seg'] = (a or b)['seg']; fo.write(json.dumps(r) + '\n')
print('total Bash calls', tot['calls'], 'result chars', tot['chars'], 'calls without a result', tot['nores'])
for k, v in per.items(): print('  ', k, v)
for k, v in cls.items():
    print(f"{k:8} n={v['n']:6} ({100*v['n']/tot['calls']:.2f}% calls) chars={v['chars']:11} ({100*v['chars']/tot['chars']:.2f}% chars) "
          f"median_chars={med(v['ch'])} median_secs={med(v['dt'])} p90_secs={sorted(v['dt'])[int(.9*len(v['dt']))] if v['dt'] else None} n_secs={len(v['dt'])}")
