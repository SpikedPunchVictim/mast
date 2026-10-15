# for each surviving mutant: build it, index p1..p4, diff the dumps against the unmutated build's
import subprocess, sys, os, re, importlib.util, shutil
S='$S'
WT=S+'/mutwt'
src=open(S+'/scripts/mutate.py').read()
ns={}
exec(src.split("only = sys.argv[3:]")[0].replace("WT = sys.argv[1]; OUT = sys.argv[2]",""), ns)
M=ns['M']
surv=[l.split('\t')[0] for l in open(S+'/mut.out') if '\tSURVIVED' in l]
out=open(S+'/mutbuild.out','a')
def dump(tag, p):
    st=f'{S}/mutst/{tag}-{p}'
    shutil.rmtree(st, ignore_errors=True)
    r=subprocess.run(['node', f'{WT}/dist/cli/index.js','index',f'{S}/{p}','--state-dir',st],capture_output=True,text=True)
    if r.returncode!=0: return 'INDEX FAILED '+r.stderr[-300:]
    return subprocess.run([S+'/scripts/dump.sh', st],capture_output=True,text=True).stdout
for mid,f,old,new in M:
    if mid not in surv or (len(sys.argv)>1 and mid not in sys.argv[1:]): continue
    path=os.path.join(WT,f); s=open(path).read()
    open(path,'w').write(s.replace(old,new))
    try:
        b=subprocess.run(['pnpm','exec','tsc'],cwd=WT,capture_output=True,text=True)
        errs=[l for l in b.stdout.split('\n') if 'error TS' in l]
        res=[]
        for p in ['p1','p2','p3','p4']:
            d=dump(mid,p); ref=open(f'{S}/{p}.new.dump').read()
            a=set(d.split('\n')); r=set(ref.split('\n'))
            diff=[f'  {p} mutant only: {l}' for l in sorted(a-r)]+[f'  {p} unmutated only: {l}' for l in sorted(r-a)]
            res+=diff
        out.write(f"{mid}\t{'DIFFERS' if res else 'SAME'}\t(tsc errors: {len(errs)})\n"+'\n'.join(res[:12])+('\n' if res else '')); out.flush()
    finally:
        open(path,'w').write(s)
