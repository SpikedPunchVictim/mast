#!/usr/bin/env python3
"""Replay class (a) fires against clones of the grizzly repos. Read-only on the sources (clones live under $T/m8).
usage: GIT_OPTIONAL_LOCKS=0 python3 -I replay.py MATCHED_JSONL WORKDIR MAST_CLI N_SAMPLE OUT_JSONL
 WORKDIR holds clone-<pl|sv|exp|wip>/ (git clone of $GRIZZLY/grizzly-<x>) ; state dirs are created as WORKDIR/state-<x>.
Rows written to OUT_JSONL contain pattern text from another project: scratch only."""
import json, os, random, re, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from matcher import class_a, clean_pattern

matched, work, mast, n, out = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5]
HOME = os.path.expanduser('~')
ROOT = HOME + '/projects/grizzly/grizzly-'
ENV = dict(os.environ, GIT_OPTIONAL_LOCKS='0')


def sh(cmd, cwd, timeout=90):
    return subprocess.run(cmd, cwd=cwd, env=ENV, capture_output=True, text=True, timeout=timeout, errors='replace')


def resolve(r):
    cwd = r['cwd'] or ''
    for x in ('pl', 'sv', 'exp', 'wip'):
        base = ROOT + x
        if cwd == base or cwd.startswith(base + '/'):
            return x, os.path.relpath(cwd, base)
    return None, None


rows = [json.loads(l) for l in open(matched)]
rows = [r for r in rows if r['cls'] == 'a']
for r in rows: r['repo'], r['rel'] = resolve(r)
ok = [r for r in rows if r['repo']]
print('class a', len(rows), 'resolvable to a main checkout', len(ok), file=sys.stderr)
ok.sort(key=lambda r: (r['project'], r['session'], r['seq']))
sample = random.Random(8).sample(ok, min(n, len(ok)))
sample.sort(key=lambda r: (r['repo'], r['ts_use']))
cur = {}
res = []
safe = re.compile(r'\$\(|`|>(?!&)(?<!2>)|\brm\b')
def stripped(seg): return re.sub(r'^(?:rtk\s+(?:proxy\s+)?)', '', seg).replace('rtk proxy ', '')
for r in sample:
    repo = r['repo']; cl = f'{work}/clone-{repo}'
    sha = sh(['git', 'rev-list', '-n1', '--before=' + r['ts_use'], 'origin/HEAD'], cl).stdout.strip()
    row = {'repo': repo, 'sha': sha[:10], 'shell_recorded': r['chars'], 'secs': None}
    if not sha: row['skip'] = 'no commit before call'; res.append(row); continue
    if cur.get(repo) != sha:
        sh(['git', 'checkout', '-q', '-f', '--detach', sha], cl); sh(['git', 'clean', '-fdq'], cl)
        sh(['node', mast, 'index', '.', '--state-dir', f'{work}/state-{repo}'], cl, 900)
        cur[repo] = sha
    p = class_a(r['cmd'])
    alts = [clean_pattern(x) for x in re.split(r'\\\||\|', p['pattern'])]
    row['ntok'] = len(alts); row['endparen'] = bool(re.search(r'\(\s*$|\\\($', p['pattern']))
    # shell re-run (cross-check only)
    seg = stripped(r['seg']); cwd = os.path.join(cl, r['rel']); cwd = cwd if os.path.isdir(cwd) else cl
    row['rerun_cwd_ok'] = cwd != cl or r['rel'] in ('.', '')
    if safe.search(seg.replace('2>/dev/null', '').replace('2>&1', '')): row['rerun'] = None
    else:
        try: row['rerun'] = len(sh(['/bin/sh', '-c', seg], cwd).stdout)
        except Exception: row['rerun'] = None
    hits = []
    try:
        for ln in sh(['/bin/sh', '-c', seg], cwd).stdout.splitlines()[:400]:
            m = re.match(r'^([^:\s][^:]*?)(?::\d+:|:|$)', ln)
            if m: hits.append(os.path.normpath(os.path.join(os.path.relpath(cwd, cl), m.group(1))))
    except Exception: pass
    hit_files = list(dict.fromkeys(hits))
    # mast side: registered = mast_search, default limit
    q = json.dumps({'query': ' '.join(alts)})
    mr = sh(['node', mast, 'query', 'mast_search', q, '.', '--state-dir', f'{work}/state-{repo}', '--json'], cl)
    row['mast_search'] = len(mr.stdout)
    try: mfiles = [x['file_path'] for x in json.loads(mr.stdout).get('results', [])]
    except Exception: mfiles = []
    row['mast_nres'] = len(mfiles)
    if len(alts) == 1:
        cr = sh(['node', mast, 'query', 'mast_callers', json.dumps({'symbol': alts[0]}), '.', '--state-dir', f'{work}/state-{repo}', '--json'], cl)
        row['mast_callers'] = len(cr.stdout)
    nxt = r.get('next') or ''
    followed = [f for f in hit_files if f in nxt or (len(os.path.basename(f)) >= 6 and os.path.basename(f) in nxt)]
    row['n_hit_files'] = len(hit_files); row['followed'] = len(followed)
    row['served'] = (any(f in mfiles for f in followed) if followed else None)
    row['top_in_mast'] = (hit_files[0] in mfiles) if hit_files else None
    row['any_hit_in_mast'] = any(f in mfiles for f in hit_files) if hit_files else None
    row['next_tool'] = r.get('next_tool')
    row['secs'] = None
    res.append(row)
with open(out, 'w') as fo:
    for x in res: fo.write(json.dumps(x) + '\n')
print('wrote', len(res), file=sys.stderr)
