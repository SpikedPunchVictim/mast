#!/bin/zsh
# usage: dump.sh <state dir>  -> edges / member_types / chain_reads as names
db=$1/graph.db
selfcol=$(sqlite3 $db "SELECT count(*) FROM pragma_table_info('member_types') WHERE name='is_self'")
if [[ $selfcol == 1 ]]; then selfx="CASE WHEN m.is_self=1 THEN 'ITSELF ' ELSE '' END||"; else selfx=""; fi
echo "## edges"
sqlite3 $db "SELECT ff.path||':'||COALESCE(e.call_line,'')||char(9)||tf.path||':'||ts.name||'@'||ts.line||char(9)||e.edge_type||' '||COALESCE(e.resolution,'')||' from '||fs.name FROM edges e JOIN symbols fs ON fs.id=e.from_id JOIN files ff ON ff.id=fs.file_id JOIN symbols ts ON ts.id=e.to_id JOIN files tf ON tf.id=ts.file_id WHERE COALESCE(e.resolution,'')!='checker' ORDER BY 1" 
echo "## member_types"
sqlite3 $db "SELECT CASE WHEN m.is_static=1 THEN 'static ' ELSE '' END||f.path||':'||o.name||'@'||o.line||'.'||m.member||CASE WHEN m.is_call=1 THEN '()' ELSE '' END||' is '||CASE WHEN m.awaited=1 THEN 'promise of ' ELSE '' END||${selfx}tf.path||':'||t.name||'@'||t.line||' ('||t.kind||')' FROM member_types m JOIN symbols o ON o.id=m.owner_id JOIN files f ON f.id=o.file_id JOIN symbols t ON t.id=m.type_id JOIN files tf ON tf.id=t.file_id ORDER BY 1"
echo "## chain_reads"
sqlite3 $db "SELECT f.path||' read '||tf.path||':'||ts.name||'@'||ts.line FROM chain_reads r JOIN files f ON f.id=r.from_file_id JOIN symbols ts ON ts.id=r.to_id JOIN files tf ON tf.id=ts.file_id ORDER BY 1"
echo "## orphans"
sqlite3 $db "SELECT 'orphan member_types', count(*) FROM member_types m WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.id=m.owner_id) OR NOT EXISTS (SELECT 1 FROM symbols s WHERE s.id=m.type_id); SELECT 'orphan chain_reads', count(*) FROM chain_reads r WHERE NOT EXISTS (SELECT 1 FROM symbols s WHERE s.id=r.to_id) OR NOT EXISTS (SELECT 1 FROM files f WHERE f.id=r.from_file_id)"
