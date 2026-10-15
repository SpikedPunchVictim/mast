#!/usr/bin/env python3
"""usage: python3 -I analyze.py calls.jsonl calls.jsonl.totals.json  -> prints tables (stdout)"""
import json, sys, collections, statistics as st
rows = [json.loads(l) for l in open(sys.argv[1])]
tot = json.load(open(sys.argv[2]))
def pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(len(xs) * p))] if xs else 0
def ch(r): return r['result_chars'] or 0
def group(r):
    if r['scope'] == 'mast': return 'mast'
    if r['intent'] == 'plan_cli': return r['scope'] + ':plan_cli'
    if r['intent'] == 'write_only': return r['scope'] + ':write_only'
    return r['scope'] + ':read'
print('== A. headline (calls; result chars; share of ALL tool-result chars)')
for p in ('pl', 'sv'):
    T = tot[p]; print(p, 'ALL calls', T['all_calls'], 'chars', T['all_result_chars'], 'sessions+subagent files', T['files'], 'Bash share chars %.1f%%' % (100 * T['by_tool_all_chars']['Bash'] / T['all_result_chars']))
    G = collections.defaultdict(lambda: [0, 0, 0, 0])
    for r in rows:
        if r['project'] != p: continue
        g = group(r); G[g][0] += 1; G[g][1] += ch(r)
        if r['certainty'] == 'pure': G[g][2] += 1; G[g][3] += ch(r)
    for g, v in sorted(G.items()):
        print('  %-22s calls %5d chars %9d (%.1f%% of all)  | pure-only calls %5d chars %9d (%.1f%%)' % (g, v[0], v[1], 100 * v[1] / T['all_result_chars'], v[2], v[3], 100 * v[3] / T['all_result_chars']))
print()
print('== A2. subagent vs main for arch reads')
c = collections.defaultdict(lambda: [0, 0])
for r in rows:
    if group(r) == 'arch:read': k = (r['project'], 'main' if r['agent'] == 'main' else 'subagent'); c[k][0] += 1; c[k][1] += ch(r)
for k, v in sorted(c.items()): print(' ', k, v)
print()
print('== B. intent distribution, arch:read (all) | pure only; chars p50/p90')
for p in ('pl', 'sv', 'both'):
    print('-', p)
    I = collections.defaultdict(list); IP = collections.defaultdict(list)
    for r in rows:
        if group(r) != 'arch:read' or (p != 'both' and r['project'] != p): continue
        I[r['intent']].append(ch(r))
        if r['certainty'] in ('pure', 'explicit_md'): IP[r['intent']].append(ch(r))
    n = sum(len(v) for v in I.values()); cc = sum(sum(v) for v in I.values())
    for k, v in sorted(I.items(), key=lambda kv: -sum(kv[1])):
        w = IP.get(k, [])
        print('  %-20s all n=%4d (%4.1f%%) chars=%8d (%4.1f%%) p50=%5d p90=%6d | pure n=%4d chars=%8d p50=%5d' % (k, len(v), 100 * len(v) / n, sum(v), 100 * sum(v) / cc, pct(v, .5), pct(v, .9), len(w), sum(w), pct(w, .5)))
    print('  TOTAL n=%d chars=%d' % (n, cc))
print()
print('== C. tags on arch:read (non-exclusive) n / chars')
T = collections.defaultdict(lambda: [0, 0]); Tp = collections.defaultdict(lambda: [0, 0])
for r in rows:
    if group(r) != 'arch:read': continue
    for t in r.get('tags') or []:
        T[t][0] += 1; T[t][1] += ch(r)
        if r['certainty'] in ('pure', 'explicit_md'): Tp[t][0] += 1; Tp[t][1] += ch(r)
for t, v in sorted(T.items()): print('  %-22s all n=%4d chars=%8d | pure n=%4d chars=%8d' % (t, v[0], v[1], Tp[t][0], Tp[t][1]))
print()
print('== D. plan CLI subcommands (all Bash with plan invocation, any scope)')
c = collections.Counter(); cc = collections.Counter()
for r in rows:
    for s in r.get('plan_subs') or []: c[(r['project'], s)] += 1; cc[(r['project'], s)] += ch(r)
for k, v in sorted(c.items(), key=lambda kv: -kv[1])[:25]: print('  ', k, v, 'chars', cc[k])
print()
print('== E. line_range spans (lines requested by the first sed -n a,bp), arch:read pure')
sp = [r['range_lines'] for r in rows if group(r) == 'arch:read' and r['intent'] == 'line_range' and r.get('range_lines')]
print('  n', len(sp), 'p50', pct(sp, .5), 'p90', pct(sp, .9), 'mean %.1f' % (sum(sp) / max(1, len(sp))))
print()
print('== F. chains (arch:read + arch plan_cli + arch write excluded) ')
ch_rows = collections.defaultdict(list)
for r in rows:
    if group(r) == 'arch:read': ch_rows[(r['project'], r['session'], r['agent'], r['chain'])].append(r)
lens = collections.Counter(len(v) for v in ch_rows.values())
print('  chains', len(ch_rows), 'length dist', sorted(lens.items())[:14], '>=15:', sum(v for k, v in lens.items() if k >= 15))
tot_ch = sum(ch(r) for v in ch_rows.values() for r in v)
big = {k: v for k, v in ch_rows.items() if len(v) >= 3}
print('  chains>=3 calls: n', len(big), 'calls', sum(len(v) for v in big.values()), 'chars', sum(ch(r) for v in big.values() for r in v), 'of', tot_ch)
def sig(v):
    out = []
    for r in sorted(v, key=lambda r: r['seq']):
        i = r['intent']
        if not out or out[-1][0] != i: out.append([i, 1])
        else: out[-1][1] += 1
    return ' > '.join(i if n == 1 else '%s x%d' % (i, n) for i, n in out)
S = collections.defaultdict(lambda: [0, 0])
for v in ch_rows.values():
    if len(v) < 2: continue
    s = sig(v[:6]); S[s][0] += 1; S[s][1] += sum(ch(r) for r in v[:6])
print('  top chain signatures (first 6 calls of chains with >=2 arch reads): sig | n | mean chars')
for s, v in sorted(S.items(), key=lambda kv: -kv[1][0])[:18]: print('   %-90s %4d %7.0f' % (s, v[0], v[1] / v[0]))
# bigrams
B = collections.Counter(); BC = collections.defaultdict(int)
for v in ch_rows.values():
    v = sorted(v, key=lambda r: r['seq'])
    for a, b in zip(v, v[1:]): B[(a['intent'], b['intent'])] += 1; BC[(a['intent'], b['intent'])] += ch(a) + ch(b)
print('  top transitions (a -> b): n | mean chars of pair')
for k, n in B.most_common(14): print('   %-45s %4d %7.0f' % (k[0] + ' -> ' + k[1], n, BC[k] / n))
durs = []
for v in ch_rows.values():
    if len(v) >= 3:
        ts = sorted(r['ts'] for r in v)
        from datetime import datetime
        f = lambda s: datetime.fromisoformat(s.replace('Z', '+00:00'))
        durs.append((f(ts[-1]) - f(ts[0])).total_seconds())
print('  duration (s) first->last call in chains>=3 calls: n', len(durs), 'p50', pct(durs, .5), 'p90', pct(durs, .9), 'sum h %.1f' % (sum(durs) / 3600))
print()
print('== G. discovery then fetch: a toc_headings/content_search/id_lookup call followed (in chain) by line_range or whole_file naming same key or no key')
pairs = 0; pc = 0; cnt = 0
for v in ch_rows.values():
    v = sorted(v, key=lambda r: r['seq'])
    for a, b in zip(v, v[1:]):
        if a['intent'] in ('toc_headings', 'content_search', 'id_lookup') and b['intent'] in ('line_range',):
            pairs += 1; pc += ch(a) + ch(b)
print('  adjacent discovery->line_range pairs', pairs, 'chars', pc)
print()
print('== H. re-reads: same (session,agent,key) hit by arch:read calls repeatedly')
K = collections.Counter(); KC = collections.defaultdict(int)
for r in rows:
    if group(r) == 'arch:read' and r['keys']:
        for k in r['keys'][:1]: K[(r['project'], r['session'], r['agent'], k)] += 1; KC[(r['project'], r['session'], r['agent'], k)] += ch(r)
n = len(K); multi = [k for k, v in K.items() if v >= 3]
print('  distinct (agent,key)', n, 'with >=3 reads', len(multi), 'reads in those', sum(K[k] for k in multi), 'chars', sum(KC[k] for k in multi), 'of all keyed chars', sum(KC.values()))
print()
print('== I. mast calls in grizzly sessions')
c = collections.Counter(); cc = collections.Counter()
for r in rows:
    if r['scope'] == 'mast': c[(r['project'], r['tool'])] += 1; cc[(r['project'], r['tool'])] += ch(r)
for k, v in sorted(c.items()): print('  ', k, v, cc[k])
print()
print('== J. branches seen in arch:read rows')
c = collections.Counter((r['project'], r['branch']) for r in rows if group(r) == 'arch:read')
for k, v in c.most_common(12): print('  ', k, v)
print()
print('== K. agents_md / other_md read totals (not arch)')
for g in ('agents_md:read', 'other_md:read'):
    for p in ('pl', 'sv'):
        v = [ch(r) for r in rows if group(r) == g and r['project'] == p]; print('  ', g, p, len(v), sum(v))
