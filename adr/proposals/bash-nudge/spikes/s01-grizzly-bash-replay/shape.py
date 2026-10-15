#!/usr/bin/env python3
"""usage: python3 -I shape.py MATCHED_JSONL  -> distribution of matched calls (aggregates only)."""
import json, sys, os, re, statistics as st
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from matcher import class_a, class_b
rows = [json.loads(l) for l in open(sys.argv[1])]
a = [r for r in rows if r['cls'] == 'a']; b = [r for r in rows if r['cls'] == 'b']
def q(x, p): x = sorted(x); return x[min(len(x) - 1, int(p * len(x)))]
for name, g in (('a', a), ('b>=6k', b)):
    c = [r['chars'] for r in g]
    print(name, 'n', len(g), 'sum', sum(c), 'median', st.median(c), 'p10', q(c, .1), 'p90', q(c, .9), 'max', max(c))
    for lo, hi in ((0, 500), (500, 1500), (1500, 4000), (4000, 10000), (10000, 10**9)):
        s = [x for x in c if lo <= x < hi]; print(f'   [{lo},{hi}) n={len(s)} chars={sum(s)}')
single = ctx = lonly = 0
for r in a:
    p = class_a(r['cmd']); ops = p['operands']
    one_file = len(ops) == 1 and re.search(r'\.\w{1,5}$', ops[0]) and '*' not in ops[0]
    single += bool(one_file)
    ctx += bool(re.search(r'\s-[A-Za-z]*[ABC]\s*\d|\s-[ABC]\d', ' ' + p['seg']))
    lonly += bool(re.search(r'\s-[A-Za-z]*[lL]\b', ' ' + p['seg']))
print('class a with a single named file operand (recursive flag but one file):', single, 'with -A/-B/-C context:', ctx, 'files-only (-l):', lonly)
print('class a with an alternation pattern:', sum('|' in class_a(r['cmd'])['pattern'] for r in a))
print('class b distinct sessions:', len({(r['project'], r['session']) for r in b}), 'class a distinct sessions:', len({(r['project'], r['session']) for r in a}))
print('class b under arch/ :', sum('arch/' in r['seg'] for r in b), 'chars', sum(r['chars'] for r in b if 'arch/' in r['seg']))
print('class a in subagent calls:', sum(r['sub'] for r in a), 'class b:', sum(r['sub'] for r in b))
