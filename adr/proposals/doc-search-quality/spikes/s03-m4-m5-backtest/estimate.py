#!/usr/bin/env python3
"""Counterfactual cost of M4 (outline/section) and M5 (locate) over recorded grizzly arch-Markdown reads.
usage: python3 -I estimate.py CALLS_JSONL PL_REPO SV_REPO
Reads the repos read-only (open() and `git log` only). Prints a report to stdout; prints no transcript content."""
import sys, json, os, re, statistics as st, subprocess, collections, datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mdparse as M
import ops as O

CALLS, REPO = sys.argv[1], {'pl': sys.argv[2], 'sv': sys.argv[3]}
DOCS = {}
TEXTS = {}


HIST = {'on': True}
LOGS = {}
HSTAT = collections.Counter()


def _revs(proj, rel):
    k = (proj, rel)
    if k not in LOGS:
        out = subprocess.run(['git', '-C', REPO[proj], 'log', '--format=%ct %H', '--', rel], capture_output=True, text=True).stdout
        LOGS[k] = [(int(a), b) for a, b in (l.split() for l in out.splitlines())]
    return LOGS[k]


def doc_of(proj, rel, ts=None):
    """content of rel as of the last commit on the checkout's history at or before ts (committed state only:
    edits not yet committed at read time are invisible); falls back to the working tree."""
    if HIST['on'] and ts is not None:
        for ct, rev in _revs(proj, rel):
            if ct <= ts:
                k = (proj, rel, rev)
                if k not in DOCS:
                    r = subprocess.run(['git', '-C', REPO[proj], 'show', f'{rev}:{rel}'], capture_output=True, text=True, errors='replace')
                    DOCS[k] = M.parse(rel, r.stdout) if r.returncode == 0 else None
                if DOCS[k] is not None:
                    HSTAT['hist'] += 1
                    return DOCS[k]
                break
        HSTAT['cur_fallback'] += 1
    k = (proj, rel)
    if k not in DOCS:
        with open(os.path.join(REPO[proj], rel), encoding='utf-8', errors='replace') as f:
            DOCS[k] = M.parse(rel, f.read())
    return DOCS[k]


def text_of(proj, rel):
    k = (proj, rel)
    if k not in TEXTS:
        with open(os.path.join(REPO[proj], rel), encoding='utf-8', errors='replace') as f:
            TEXTS[k] = f.read()
    return TEXTS[k]


def pct(v, p):
    if not v: return 0
    v = sorted(v)
    return v[min(len(v) - 1, int(round(p * (len(v) - 1))))]


def med(v):
    return st.median(v) if v else 0


# ------------------------------------------------------------------ counterfactual per call
class Cfg:
    def __init__(self, depth=6, cover='best', nlines=2, limit=10, whole_mode='partial', exact=False):
        self.depth, self.cover, self.nlines, self.limit, self.whole_mode, self.exact = depth, cover, nlines, limit, whole_mode, exact


def cover_sizes(d, a, b, cfg):
    """sizes of the section call(s) that deliver lines a..b; flags. None if the range is past EOF (drift)."""
    n = d.ends
    if a < 0: a = max(1, n + a + 1)
    if b is None or b > n: b = n
    if a > n: return None, {'beyond': True}
    a = max(1, a)
    if cfg.exact:
        return [M.chars(d, a, b) + 60], {'aligned': False}
    hs = d.headings
    first = hs[0]['line'] if hs else n + 1
    if b < first:
        return [M.preamble_chars(d)], {'aligned': False}
    node = None
    if a >= first:
        for h in hs:
            if h['line'] <= a and h['sub_end'] >= b and (node is None or h['level'] >= node['level']):
                node = h
    sub = [M.section_chars(d, node, True)] if node is not None else None
    own = []
    if a < first: own.append(M.preamble_chars(d))
    for h in hs:
        if h['line'] <= b and h['own_end'] >= a:
            own.append(M.section_chars(d, h, False))
    al = False
    for h in hs:
        if h['line'] == a and (abs(h['own_end'] - b) <= 1 or abs(h['sub_end'] - b) <= 1): al = True
    fl = {'aligned': al}
    if cfg.cover == 'subtree' and sub: return sub, fl
    if cfg.cover == 'own' or sub is None: return own, fl
    return (sub if sub[0] <= sum(own) else own), fl


def name_sections(d, rx, eof):
    r = re.compile(rx)
    k = next((i for i, h in enumerate(d.headings) if r.search(d.lines[h['line'] - 1])), None)
    if k is None: return None
    h = d.headings[k]
    sizes = [M.section_chars(d, h, True)]
    if eof:
        for h2 in d.headings[k + 1:]:
            if h2['line'] > h['sub_end'] and h2['level'] <= h['level']:
                sizes.append(M.section_chars(d, h2, True))
    return sizes


def cf_call(proj, ops_, cfg, later, ts, ac=None):
    """-> (items[(kind, chars)], flags Counter) or (None, reason). later: file -> [(a,b)] read after a whole-file read."""
    items, fl = [], collections.Counter()
    fm_files, plain = [], []
    for o in ops_:
        if o['kind'] in ('FM', 'LIST'):
            fm_files += o['files']
        elif o['kind'] == 'RANGE' and o.get('head') and o['a'] == 1:
            d = doc_of(proj, o['files'][0], ts)
            if d.fm_end and o['b'] <= max(d.fm_end + 4, 12):
                fm_files += o['files']
            else:
                plain.append(o)
        else:
            plain.append(o)
    files_other = {f for o in plain if o['kind'] != 'SIZE' for f in o['files']}
    fm_files = sorted(set(fm_files))
    if fm_files:
        if len(fm_files) == 1:
            items.append(('outline', len(M.outline_file(doc_of(proj, fm_files[0], ts), cfg.depth))))
        else:
            items.append(('outline', sum(len(M.outline_line(doc_of(proj, f, ts))) for f in fm_files)))
        fl['fm_or_list'] += 1
    for o in plain:
        k = o['kind']
        if k == 'SIZE':
            if o['files'][0] not in files_other and not fm_files:
                items.append(('outline', len(M.outline_file(doc_of(proj, o['files'][0], ts), cfg.depth))))
        elif k == 'HEAD':
            for f in o['files']:
                items.append(('outline', len(M.outline_file(doc_of(proj, f, ts), cfg.depth))))
        elif k == 'RANGE':
            d = doc_of(proj, o['files'][0], ts)
            sizes, f2 = cover_sizes(d, o['a'], o['b'], cfg)
            if sizes is None: return None, 'drift-beyond'
            fl['range'] += 1
            fl['aligned' if f2.get('aligned') else 'unaligned'] += 1
            items += [('section', x) for x in sizes]
        elif k == 'SECTION_NAME':
            d = doc_of(proj, o['files'][0], ts)
            sizes = name_sections(d, o['rx'], o['eof'])
            if sizes is None: return None, 'drift-nomatch'
            fl['byname'] += 1
            items += [('section', x) for x in sizes]
        elif k == 'WHOLE':
            d = doc_of(proj, o['files'][0], ts)
            fl['whole'] += 1
            if cfg.whole_mode == 'whole':
                items.append(('section', (min(d.nchars, ac) if ac is not None else d.nchars) + 80))
            else:
                used = later.get(o['files'][0])
                items.append(('outline', len(M.outline_file(d, cfg.depth))))
                if used:
                    for (a, b) in used:
                        sz, _ = cover_sizes(d, a, b, cfg)
                        if sz: items += [('section', x) for x in sz]
                    fl['whole_E'] += 1
                else:
                    lv = [h for h in d.headings if h['level'] <= 2] or d.headings
                    mid = med([M.section_chars(d, h, True) for h in lv]) if lv else d.nchars
                    items.append(('section', int(mid)))
                    fl['whole_L'] += 1
        elif k == 'GREP':
            if o['named'] and any(p['kind'] in ('RANGE', 'SECTION_NAME') and p['files'][0] in o['files'] for p in plain):
                fl['named_merged'] += 1
                continue
            hits = []
            use_ts = ts if len(o['files']) <= 40 else None
            for f in o['files']:
                if len(o['files']) > 40 and not o['rx'].search(text_of(proj, f)):
                    continue
                d = doc_of(proj, f, use_ts)
                hs = M.locate_hits(d, o['rx'], 2, cfg.nlines)
                if hs: hits.append((d, hs))
            txt, nh = M.locate_render(hits, cfg.limit)
            items.append(('locate', len(txt)))
            fl['grep'] += 1
            if len(o['files']) > 40: fl['grep_dirscope_current_content'] += 1
            if nh > cfg.limit: fl['locate_truncated'] += 1
            if o['ctx'] >= 5 and hits:
                d0, hs0 = hits[0]
                sz, _ = cover_sizes(d0, hs0[0][3][0][0], hs0[0][3][0][0] + o['ctx'], cfg)
                if sz: items += [('section', x) for x in sz]
                fl['ctx_section'] += 1
    return items, fl


def merge_B(items):
    kinds = {}
    for k, c in items:
        kinds[k] = kinds.get(k, 0) + c
    return len(kinds), sum(kinds.values())


# ------------------------------------------------------------------ data
rows = [json.loads(l) for l in open(CALLS)]
arch = [r for r in rows if r['scope'] == 'arch' and r['intent'] not in ('plan_cli', 'write_only')]
ARCH_CHARS = sum(r['result_chars'] or 0 for r in arch)
print('arch read rows', len(arch), 'result chars', ARCH_CHARS)
chains = collections.defaultdict(list)
for r in arch:
    chains[(r['project'], r['session'], r['agent'], r['chain'])].append(r)
for c in chains.values():
    c.sort(key=lambda r: r['seq'])
print('chains', len(chains), ' (same session+agent+chain id as extract.py; arch read rows only)')

SINCE = '2026-09-29'
MT = {}
for p, repo in REPO.items():
    out = subprocess.run(['git', '-C', repo, 'log', '--since=' + SINCE, '--name-only', '--format=@%ct'], capture_output=True, text=True).stdout
    ct = 0
    for ln in out.splitlines():
        if ln.startswith('@'): ct = int(ln[1:])
        elif ln.strip(): MT[(p, ln.strip())] = max(MT.get((p, ln.strip()), 0), ct)
    dirty = subprocess.run(['git', '-C', repo, 'status', '--porcelain', '--', 'arch', '.agents'], capture_output=True, text=True).stdout
    print('repo', p, 'HEAD', subprocess.run(['git', '-C', repo, 'rev-parse', '--short', 'HEAD'], capture_output=True, text=True).stdout.strip(),
          '| distinct paths changed in history since', SINCE, ':', len([1 for k in MT if k[0] == p]), '| uncommitted status lines under arch/.agents:', len(dirty.splitlines()))


def epoch(ts):
    return datetime.datetime.fromisoformat(ts.replace('Z', '+00:00')).timestamp()


ctxs = {p: O.Ctx(REPO[p]) for p in REPO}
parsed = {}
status_ct, status_chars, reasons = collections.Counter(), collections.Counter(), collections.Counter()
for key, rs in chains.items():
    for r in rs:
        pc = O.parse_call(r, ctxs[r['project']])
        pc['ts'] = epoch(r['ts'])
        parsed[id(r)] = pc
        s = pc['status'] + ('+trunc' if pc['trunc'] else '')
        status_ct[s] += 1
        status_chars[s] += r['result_chars'] or 0
        if pc['status'] == 'unparsed':
            reasons[pc['reason'] if pc['reason'].startswith('tool:') else pc['reason'].split(':')[0]] += 1


def chain_class(ops_seq):
    kinds = [k for k, _, _ in ops_seq]
    fetch = ('RANGE', 'SECTION_NAME')
    for i, (k, fs, _) in enumerate(ops_seq):
        if k == 'HEAD' and any(k2 in fetch and (set(f2) & set(fs)) for k2, f2, _ in ops_seq[i + 1:]):
            return 'headings->section'
    for i, (k, fs, ds) in enumerate(ops_seq):
        if k == 'GREP' and any(k2 in fetch and (ds or set(f2) & set(fs)) for k2, f2, _ in ops_seq[i + 1:]):
            return 'term grep->section'
    if 'WHOLE' in kinds: return 'whole-file read'
    if any(k in fetch for k in kinds) and not any(k in ('GREP', 'HEAD', 'FM', 'LIST') for k in kinds): return 'direct range (no discovery)'
    if any(k in fetch for k in kinds): return 'range + side lookup'
    return 'pointer/value lookup'


def run(cfg, include_trunc=False, drop_drift=False, drop_fallback=False):
    res, excl = [], collections.Counter()
    for key, rs in chains.items():
        proj = key[0]
        inc = []
        for r in rs:
            p = parsed[id(r)]
            if p['status'] != 'ok' or (p['trunc'] and not include_trunc):
                excl['not-computable'] += 1; continue
            inc.append((r, p))
        if not inc:
            continue
        later = collections.defaultdict(list)
        for i, (r, p) in enumerate(inc):
            for o in p['ops']:
                if o['kind'] == 'RANGE':
                    if any(o2['kind'] == 'WHOLE' and o2['files'][0] == o['files'][0] for _, p2 in inc[:i] for o2 in p2['ops']):
                        later[o['files'][0]].append((o['a'], o['b']))
        calls, drifted, bad = [], False, 0
        for r, p in inc:
            fb0 = HSTAT['cur_fallback']
            items, fl = cf_call(proj, p['ops'], cfg, later, p['ts'], r['result_chars'] or 0)
            fbk = HSTAT['cur_fallback'] > fb0
            if items is None:
                excl[fl] += 1; bad += 1; continue
            if drop_fallback and fbk:
                excl['drop-fallback'] += 1; continue
            dr = any(MT.get((proj, f), 0) > p['ts'] for o in p['ops'] for f in o['files'])
            if drop_drift and dr:
                excl['drop-drift'] += 1; continue
            bc, bch = merge_B(items)
            calls.append(dict(r=r, p=p, ac=r['result_chars'] or 0, A_calls=len(items), A_chars=sum(c for _, c in items), B_calls=bc, B_chars=bch, fl=fl, items=items, dr=dr, fb=fbk))
        if not calls: continue
        seq = [(o['kind'], o['files'], o.get('dirscope', False)) for c in calls for o in c['p']['ops']]
        x = dict(key=key, cls=chain_class(seq), n=len(calls), n_all=len(rs), ac=sum(c['ac'] for c in calls), calls=calls, flags=collections.Counter())
        for m in 'AB':
            x[m + '_calls'] = sum(c[m + '_calls'] for c in calls); x[m + '_chars'] = sum(c[m + '_chars'] for c in calls)
        for c in calls: x['flags'].update(c['fl'])
        x['drifted'] = any(c['dr'] for c in calls)
        res.append(x)
    return res, excl


def table(res, title, mode='A'):
    print(f'\n-- {title}: {len(res)} chains')
    by = collections.defaultdict(list)
    for x in res: by[x['cls']].append(x)
    tot = [0] * 5
    print(f"{'class':28s} {'n':>4s} {'act calls':>9s} {'act chars':>9s} {'cf calls':>8s} {'cf chars':>9s} {'chars sav':>9s} {'calls sav':>9s} win/lose/tie | per-chain med act->cf | p90 act->cf")
    for cls, xs in sorted(by.items(), key=lambda kv: -sum(x['ac'] for x in kv[1])):
        cc = sum(x[mode + '_calls'] for x in xs); ch = sum(x[mode + '_chars'] for x in xs)
        ac = sum(x['ac'] for x in xs); na = sum(x['n'] for x in xs)
        w = sum(1 for x in xs if x[mode + '_chars'] < x['ac']); l = sum(1 for x in xs if x[mode + '_chars'] > x['ac'])
        print(f"{cls:28s} {len(xs):4d} {na:9d} {ac:9d} {cc:8d} {ch:9d} {100*(ac-ch)/max(ac,1):8.1f}% {100*(na-cc)/max(na,1):8.1f}% {w}/{l}/{len(xs)-w-l} | {med([x['ac'] for x in xs]):.0f}->{med([x[mode+'_chars'] for x in xs]):.0f} | {pct([x['ac'] for x in xs],.9):.0f}->{pct([x[mode+'_chars'] for x in xs],.9):.0f}")
        for i, v in enumerate((len(xs), na, ac, cc, ch)): tot[i] += v
    print(f"{'TOTAL':28s} {tot[0]:4d} {tot[1]:9d} {tot[2]:9d} {tot[3]:8d} {tot[4]:9d} {100*(tot[2]-tot[4])/max(tot[2],1):8.1f}% {100*(tot[1]-tot[3])/max(tot[1],1):8.1f}%")
    oracle = sum(min(x['ac'], x[mode + '_chars']) for x in res)
    print(f"   oracle per chain (mast only where smaller; needs foresight, upper bound): cf chars {oracle} = {100*(tot[2]-oracle)/max(tot[2],1):.1f}% saved")
    d_ = [x['ac'] - x[mode + '_chars'] for x in res]
    print(f"   per-chain saved chars: median {med(d_):.0f} p10 {pct(d_,.1):.0f} p90 {pct(d_,.9):.0f} | chains with cf calls > act: {sum(1 for x in res if x[mode+'_calls']>x['n'])}, equal: {sum(1 for x in res if x[mode+'_calls']==x['n'])}, fewer: {sum(1 for x in res if x[mode+'_calls']<x['n'])}")


def totals(res, m='A'):
    return (len(res), sum(x['n'] for x in res), sum(x['ac'] for x in res), sum(x[m + '_calls'] for x in res), sum(x[m + '_chars'] for x in res))


def sens_line(name, res):
    n, nc, a, cc, ch = totals(res)
    ccb, chb = totals(res, 'B')[3:]
    print(f'  {name:52s} chains {n:4d} calls {nc:5d} act {a:8d} | A: cf {ch:8d} chars {100*(a-ch)/a:6.1f}% calls {100*(nc-cc)/nc:6.1f}% | B: chars {100*(a-chb)/a:6.1f}% calls {100*(nc-ccb)/nc:6.1f}%')


if __name__ == '__main__':
    print('\n== A. parse coverage of the arch read calls')
    for s_, n in status_ct.most_common():
        print(f'  {s_:18s} calls {n:5d}  chars {status_chars[s_]:9d} ({100*status_chars[s_]/ARCH_CHARS:.1f}% of arch read chars)')
    print('  unparsed reasons (calls):', reasons.most_common(14))
    base = Cfg()
    resA, excl = run(base)
    print('  excluded calls while building chains:', dict(excl))
    print('  doc content source for ops: historical commit', HSTAT['hist'], '| fell back to working tree', HSTAT['cur_fallback'])
    n, nc, a, _, _ = totals(resA)
    print(f'  COMPUTABLE: {nc} calls ({100*nc/len(arch):.1f}% of arch read calls), {a} result chars ({100*a/ARCH_CHARS:.1f}%), in {n} chains (restricted to their computable calls; {sum(x["n_all"] for x in resA)} calls in those chains in total)')

    print('\n== B. headline (base: outline all levels; section = best of covering-subtree vs intersecting-own-sections; locate 2 lines, limit 10; whole-file = outline + sections read later else one median H2 section)')
    table(resA, 'regime A: one mast call per op (strict API)', 'A')
    table(resA, 'regime B: same-kind ops in one Bash call batched into one mast call (requires list/multi-path args)', 'B')

    print('\n== C. sensitivity (computable chains; A = strict, B = batched)')
    for name, cfg, kw in [
        ('base', Cfg(), {}),
        ('outline depth<=3', Cfg(depth=3), {}),
        ('section: covering subtree only', Cfg(cover='subtree'), {}),
        ('section: intersecting own-sections only (excl. subsections)', Cfg(cover='own'), {}),
        ('section: accepts an exact line range (no heading rounding)', Cfg(exact=True), {}),
        ('locate 1 line per hit', Cfg(nlines=1), {}),
        ('locate limit 5', Cfg(limit=5), {}),
        ('locate limit 20', Cfg(limit=20), {}),
        ('whole-file: the whole file is needed (bound)', Cfg(whole_mode='whole'), {}),
        ('include calls whose cmd was truncated at 300 chars', Cfg(), dict(include_trunc=True)),
        ('drop calls whose file changed in history after the call', Cfg(), dict(drop_drift=True)),
        ('drop calls where any file had no commit before the call', Cfg(), dict(drop_fallback=True)),
    ]:
        r, _ = run(cfg, **kw)
        sens_line(name, r)
    HIST['on'] = False
    r, _ = run(Cfg())
    sens_line('CONTENT = working tree today instead of history', r)
    HIST['on'] = True

    print('\n== D. per-call: where the features lose (calls of one op-kind combination; regime A; base cfg)')
    kinds = collections.defaultdict(list)
    for x in resA:
        for c in x['calls']:
            kinds['+'.join(sorted({o['kind'] for o in c['p']['ops']}))].append((c['ac'], c['A_chars'], c['A_calls']))
    print(f"{'ops in call':28s} {'n':>4s} {'act med':>8s} {'cf med':>7s} {'act sum':>8s} {'cf sum':>8s} {'cf<act':>6s} {'cf>act':>6s}  cf>act among act<500 | act>=500")
    for k, v in sorted(kinds.items(), key=lambda kv: -sum(a for a, _, _ in kv[1]))[:16]:
        small = [(a, c) for a, c, _ in v if a < 500]; big = [(a, c) for a, c, _ in v if a >= 500]
        print(f"{k:28s} {len(v):4d} {med([a for a,_,_ in v]):8.0f} {med([c for _,c,_ in v]):7.0f} {sum(a for a,_,_ in v):8d} {sum(c for _,c,_ in v):8d} {sum(1 for a,c,_ in v if c<a):6d} {sum(1 for a,c,_ in v if c>a):6d}  {sum(1 for a,c in small if c>a)}/{len(small)} | {sum(1 for a,c in big if c>a)}/{len(big)}")
    allc = [c for x in resA for c in x['calls']]
    print('  by actual result size (all computable calls): bucket n act-sum cf-sum cf>act')
    for lo, hi in [(0, 300), (300, 1000), (1000, 3000), (3000, 8000), (8000, 10**9)]:
        v = [c for c in allc if lo <= c['ac'] < hi]
        print(f'    act {lo}-{hi}: n {len(v)} act {sum(c["ac"] for c in v)} cf {sum(c["A_chars"] for c in v)} cf>act {sum(1 for c in v if c["A_chars"]>c["ac"])}')

    fc = collections.Counter()
    for x in resA: fc.update(x['flags'])
    print('\n== E. op flags:', dict(fc))
    print(f'  RANGE ops (sed/head/tail/Read-with-range) whose start is a heading line and whose end is within 1 line of that section end: {fc["aligned"]} of {fc["range"]}')
    print('  single-op whole-file calls by file size (chars at call time): bucket n act-sum cf-sum cf>act')
    sizes = []
    for x in resA:
        for c in x['calls']:
            if len(c['p']['ops']) == 1 and c['p']['ops'][0]['kind'] == 'WHOLE':
                sizes.append((doc_of(x['key'][0], c['p']['ops'][0]['files'][0], c['p']['ts']).nchars, c['ac'], c['A_chars']))
    for lo, hi in [(0, 3000), (3000, 6000), (6000, 12000), (12000, 10**9)]:
        v = [s_ for s_ in sizes if lo <= s_[0] < hi]
        if v: print(f'    file {lo}-{hi}: n {len(v)} act {sum(a for _,a,_ in v)} cf {sum(c for _,_,c in v)} cf>act {sum(1 for _,a,c in v if c>a)}')

    print('\n== F. drift')
    dr = [x for x in resA if x['drifted']]
    print(f'  computable chains with >=1 op file that changed in history after the recorded call: {len(dr)} of {len(resA)} (share of act chars {100*sum(x["ac"] for x in dr)/max(1,sum(x["ac"] for x in resA)):.1f}%)')
    drc = [c for x in resA for c in x['calls'] if c['dr']]
    print(f'  computable calls with such a file: {len(drc)} of {len(allc)}')
    # historical vs working-tree alignment of RANGE starts
    HIST['on'] = True
    hs_h = hs_c = tot_r = 0
    for x in resA:
        for c in x['calls']:
            for o in c['p']['ops']:
                if o['kind'] == 'RANGE' and o['a'] > 1:
                    f = o['files'][0]
                    dh, dc = doc_of(x['key'][0], f, c['p']['ts']), doc_of(x['key'][0], f, None)
                    tot_r += 1
                    hs_h += any(h['line'] == o['a'] for h in dh.headings); hs_c += any(h['line'] == o['a'] for h in dc.headings)
    print(f'  RANGE ops starting after line 1: {tot_r}; start lands on a heading line: historical content {hs_h}, working tree {hs_c}')

    print('\n== G. output format sizes (all md files touched by computable chains, content at call time)')
    touched = {}
    for x in resA:
        for c in x['calls']:
            for o in c['p']['ops']:
                for f in o['files']: touched[(x['key'][0], f, c['p']['ts'])] = 1
    docs = [doc_of(p_, f, t) for p_, f, t in touched]
    docs = list({id(d): d for d in docs}.values())
    ol = [len(M.outline_file(d)) for d in docs]; ol3 = [len(M.outline_file(d, 3)) for d in docs]; fs = [d.nchars for d in docs]; hn = [len(d.headings) for d in docs]
    print(f'  distinct file versions {len(docs)}: chars med {med(fs):.0f} p90 {pct(fs,.9):.0f}; headings med {med(hn):.0f} p90 {pct(hn,.9):.0f} max {max(hn)}')
    print(f'  outline(file) chars: med {med(ol):.0f} p90 {pct(ol,.9):.0f} max {max(ol)}; depth<=3: med {med(ol3):.0f} p90 {pct(ol3,.9):.0f}; size ratio to file median {med([o/f for o, f in zip(ol, fs) if f]):.3f}')
    big = [(o, f) for o, f in zip(ol, fs) if f >= 12000]
    print(f'  for files >=12000 chars (n {len(big)}): outline med {med([o for o,_ in big]):.0f} p90 {pct([o for o,_ in big],.9):.0f}')
    sec2 = [M.section_chars(d, h, True) for d in docs for h in d.headings if h['level'] == 2]
    sec3 = [M.section_chars(d, h, True) for d in docs for h in d.headings if h['level'] == 3]
    print(f'  section(subtree) chars: H2 med {med(sec2):.0f} p90 {pct(sec2,.9):.0f} (n {len(sec2)}); H3 med {med(sec3):.0f} p90 {pct(sec3,.9):.0f} (n {len(sec3)})')
    ln = [len(M.outline_line(d)) for d in docs]
    print(f'  directory-mode outline line: med {med(ln):.0f} p90 {pct(ln,.9):.0f} chars')
    fmk = collections.Counter()
    for d in docs: fmk.update(d.fm.keys())
    print('  front matter keys (files containing key):', fmk.most_common(10), 'of', len(docs), 'file versions; with any front matter:', sum(1 for d in docs if d.fm))
    lc = [c['A_chars'] for x in resA for c in x['calls'] if any(o['kind'] == 'GREP' for o in c['p']['ops']) and len(c['p']['ops']) == 1]
    la = [c['ac'] for x in resA for c in x['calls'] if any(o['kind'] == 'GREP' for o in c['p']['ops']) and len(c['p']['ops']) == 1]
    print(f'  locate per single-grep call: n {len(lc)} cf chars med {med(lc):.0f} p90 {pct(lc,.9):.0f} | grep result med {med(la):.0f} p90 {pct(la,.9):.0f}; locate truncated at limit 10 in {fc["locate_truncated"]} ops of {fc["grep"]}')
    print('\n== H. replay validation (does the parsed op + content-at-call-time reproduce the recorded result size?) single-op calls without a pipe; ratio = recorded result chars / replayed chars')
    def ratios(kind, replay):
        rh, rc = [], []
        for x in resA:
            for c in x['calls']:
                ops_ = c['p']['ops']
                if len(ops_) != 1 or ops_[0]['kind'] != kind or '|' in c['r']['cmd'] or c['p']['trunc']: continue
                o = ops_[0]
                rh.append(c['ac'] / max(1, replay(doc_of(x['key'][0], o['files'][0], c['p']['ts']), o)))
                rc.append(c['ac'] / max(1, replay(doc_of(x['key'][0], o['files'][0], None), o)))
        return rh, rc
    def rep_range(d, o):
        a = o['a'] if o['a'] > 0 else max(1, d.ends + o['a'] + 1)
        return M.chars(d, a, o['b'] if o['b'] is not None else d.ends)
    def rep_whole(d, o): return d.nchars
    def rep_grep(d, o):
        return sum(len(f'{i + 1}:{l}\n') for i, l in enumerate(d.lines) if o['rx'].search(l)) if not o['ctx'] and not o['count'] and not o['listonly'] and len(o['files']) == 1 else 10**12
    for kind, fn in (('RANGE', rep_range), ('WHOLE', rep_whole), ('GREP', rep_grep)):
        rh, rc = ratios(kind, fn)
        rh2 = [v for v in rh if v < 10**6]; rc2 = [v for v in rc if v < 10**6]
        if not rh2: continue
        ex = lambda v: sum(1 for t in v if 0.97 <= t <= 1.03)
        print(f'  {kind}: n {len(rh2)} | content at call time: exact(+-3%) {ex(rh2)}, median ratio {med(rh2):.2f}, p10 {pct(rh2,.1):.2f}, p90 {pct(rh2,.9):.2f} | working tree today: exact {ex(rc2)}, median {med(rc2):.2f}, p10 {pct(rc2,.1):.2f}, p90 {pct(rc2,.9):.2f}')
    print('\n== I. per-kind size buckets (single-kind calls, regime A, base cfg): bucket by recorded result chars -> n, act sum, cf sum, cf>act')
    for kind in ('GREP', 'RANGE', 'WHOLE'):
        print(' ', kind)
        for lo, hi in [(0, 500), (500, 1500), (1500, 4000), (4000, 10000), (10000, 10**9)]:
            v = [c for x in resA for c in x['calls'] if {o['kind'] for o in c['p']['ops']} == {kind} and lo <= c['ac'] < hi]
            if v: print(f'    act {lo}-{hi}: n {len(v)} act {sum(c["ac"] for c in v)} cf {sum(c["A_chars"] for c in v)} cf>act {sum(1 for c in v if c["A_chars"]>c["ac"])}')
    print('\n== J. steering-rule simulation (regime A, computable calls): use mast only where the rule says, shell elsewhere')
    tot_a = sum(c['ac'] for c in allc)
    rule_w = rule_wg = 0
    for x in resA:
        for c in x['calls']:
            ops_ = c['p']['ops']
            if len(ops_) == 1 and ops_[0]['kind'] == 'WHOLE':
                nch = doc_of(x['key'][0], ops_[0]['files'][0], c['p']['ts']).nchars
                if nch >= 6000: rule_w += c['ac'] - c['A_chars']
            if len(ops_) == 1 and ops_[0]['kind'] == 'GREP' and c['ac'] >= 1500 and not ops_[0]['dirscope']:
                rule_wg += c['ac'] - c['A_chars']
    print(f'  rule 1, whole-file read of a file >= 6000 chars -> outline + one section: net chars saved {rule_w} = {100*rule_w/tot_a:.1f}% of computable chars (calls +1 each)')
    print(f'  rule 2, single-file grep whose shell result was >= 1500 chars -> locate: net chars saved {rule_wg} = {100*rule_wg/tot_a:.1f}% (oracle-flavoured: the size is known only after the shell call)')
    print('\n== K. potential call savings not modelled above: grep followed by a small range read (a locate with a context option could answer in one call) [inferred, not measured]')
    gl = []
    for x in resA:
        if x['cls'] != 'term grep->section': continue
        seen = False
        for c in x['calls']:
            for o in c['p']['ops']:
                if o['kind'] == 'GREP': seen = True
                elif o['kind'] == 'RANGE' and seen and o['b'] is not None and o['a'] > 0: gl.append((o['b'] - o['a'] + 1, c['ac']))
    print(f'  RANGE ops that follow a GREP in grep->section chains: {len(gl)}; window lines median {med([a for a,_ in gl]):.0f} p90 {pct([a for a,_ in gl],.9):.0f}; <=10 lines: {sum(1 for a,_ in gl if a<=10)}, <=20 lines: {sum(1 for a,_ in gl if a<=20)}, <=40 lines: {sum(1 for a,_ in gl if a<=40)}')
    allr = [(o['b'] - o['a'] + 1) for x in resA for c in x['calls'] for o in c['p']['ops'] if o['kind'] == 'RANGE' and o['b'] is not None and o['a'] > 0]
    print(f'  all bounded RANGE ops: {len(allr)}; window lines median {med(allr):.0f} p90 {pct(allr,.9):.0f}')
    print('\nHIST-source counters', dict(HSTAT))
