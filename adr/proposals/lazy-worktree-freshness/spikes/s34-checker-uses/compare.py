# X-42: compares the checker verdicts of two indexes of one checkout, and samples what is no longer dismissed.
# usage: python3 -I compare.py <before>/graph.db <after>/graph.db <checkout>
import sqlite3,sys,collections,random
a,b=[sqlite3.connect(f'file:{p}?immutable=1',uri=True) for p in sys.argv[1:3]]; root=sys.argv[3]
ed="select x.name,fx.path,y.name,fy.path from edges e join symbols x on x.id=e.from_id join files fx on fx.id=x.file_id join symbols y on y.id=e.to_id join files fy on fy.id=y.file_id where e.resolution='checker'"
ea,eb=set(a.execute(ed)),set(b.execute(ed))
print('checker edges',len(ea),len(eb)); print('lost',*sorted(ea-eb)[:12],sep='\n  '); print('gained',*sorted(eb-ea)[:12],sep='\n  ')
vq="select s.name,sf.path,s.line,f.path,v.call_site_line,v.verdict from checker_verdicts v join symbols s on s.id=v.queried_symbol_id join files sf on sf.id=s.file_id join files f on f.id=v.call_site_file_id"
va={r[:5]:r[5] for r in a.execute(vq)}; vb={r[:5]:r[5] for r in b.execute(vq)}
print('verdict changes',collections.Counter((va.get(k,'(none)'),vb.get(k,'(none)')) for k in va.keys()|vb.keys() if va.get(k)!=vb.get(k)))
gone=[k for k in va if k not in vb]; print('no longer dismissed',len(gone),'names',collections.Counter(k[0] for k in gone).most_common(15))
random.seed(1)
for n,qf,ql,f,l in random.sample(gone,min(14,len(gone))):
    bare=n.split('.')[-1]; T=open(f'{root}/{f}',errors='replace').read().split('\n')
    hit=next((f'{i+1}: {T[i].strip()[:110]}' for i in range(l-1,min(l+80,len(T))) if bare in T[i]),'?')
    print(f'- {n} ({qf}) in {f} from {l} | {hit}')
