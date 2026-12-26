# usage: python3 -I dumpcmp.py <db a> <db b> : every edge, import and star row by path and name, not by id
import sqlite3,sys,collections
Q=["select e.edge_type,fs.path,s.name,s.line,ft.path,t.name,t.line from edges e join symbols s on s.id=e.from_id join files fs on fs.id=s.file_id join symbols t on t.id=e.to_id join files ft on ft.id=t.file_id",
"select f.path,i.module,i.symbols,i.resolved_path from imports i join files f on f.id=i.file_id",
"select a.path,b.path from re_export_files r join files a on a.id=r.from_file_id join files b on b.id=r.to_file_id",
"select f.path,s.name,s.kind,s.line from symbols s join files f on f.id=s.file_id"]
a,b=[sqlite3.connect('file:'+p+'?immutable=1',uri=True) for p in sys.argv[1:3]]
for q in Q:
    x,y=[collections.Counter(c.execute(q)) for c in (a,b)]
    m,n=x-y,y-x
    print(sum(x.values()),sum(y.values()),'only a',sum(m.values()),'only b',sum(n.values()),list(m)[:2],list(n)[:2])
print('waiting',[c.execute('select count(*) from edge_repair_pending').fetchone()[0] for c in (a,b)])
