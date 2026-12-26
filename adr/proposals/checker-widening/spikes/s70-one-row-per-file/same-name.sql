-- For each name with a stored caller: what mast_callers finds with no file named (the first declaration's file), against every file declaring the name.
with d as (select s.name, f.path, max(s.is_exported) x, sum((select count(*) from edges e where e.to_id=s.id and e.edge_type='POTENTIAL_CALL')) n
           from symbols s join files f on f.id=s.file_id where s.kind<>'export' group by s.name, f.path),
r as (select *, row_number() over (partition by name order by x desc, path) rn from d),
g as (select name, count(*) files, sum(n) total, sum(case when rn=1 then n else 0 end) first from r group by name)
select 'names with callers', sum(total>0), 'declared in several files', sum(total>0 and files>1), 'answered 0', sum(total>0 and first=0), 'answered some of them', sum(first>0 and first<total) from g;
