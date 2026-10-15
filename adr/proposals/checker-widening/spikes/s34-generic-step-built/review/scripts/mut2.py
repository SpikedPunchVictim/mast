#!/usr/bin/env python3
# For each named mutation: which of the zz-review tests fail (baseline: only 'a this parameter written with T' fails)
import subprocess, os, re, sys
sys.argv = [sys.argv[0]]
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(R, 'scripts/mutate.py')).read()
ns = {'__file__': os.path.join(R, 'scripts/mutate.py')}
exec(src.split("only = sys.argv")[0], ns)
M = ns['M']; ORIG = ns['ORIG']
env = dict(os.environ, TMPDIR=os.path.join(M, 'tmp'))
want = ['repair: position']
def run():
    r = subprocess.run([os.path.join(M, 'node_modules/.bin/vitest'), 'run', 'src/indexer/__tests__/zz-review.test.ts'], cwd=M, env=env, capture_output=True, text=True)
    out = re.sub(r'\x1b\[[0-9;]*m', '', r.stdout + r.stderr)
    return sorted(set(m.group(1).strip() for m in re.finditer(r'FAIL .*absence > (.*)', out)))
print('baseline fails:', run())
for name, rel, old, new in ns['MUTS']:
    if not any(w in name for w in want): continue
    path = os.path.join(M, 'src', rel); s = open(os.path.join(ORIG, rel)).read()
    open(path, 'w').write(s.replace(old, new))
    print(f'{name}: fails {run()}')
    open(path, 'w').write(s)
