#!/bin/zsh
# usage: dump.sh <state dir>  -> edges / member_types / constant_types / chain_reads as names
db=$1/graph.db
echo "## edges"
sqlite3 $db "SELECT ff.path||':'||COALESCE(e.call_line,'')||char(9)||tf.path||':'||ts.name||'@'||ts.line||char(9)||e.edge_type||' '||COALESCE(e.resolution,'')||' from '||fs.name FROM edges e JOIN symbols fs ON fs.id=e.from_id JOIN files ff ON ff.id=fs.file_id JOIN symbols ts ON ts.id=e.to_id JOIN files tf ON tf.id=ts.file_id WHERE COALESCE(e.resolution,'')!='checker' ORDER BY 1"
echo "## member_types"
sqlite3 $db "SELECT CASE WHEN m.is_static=1 THEN 'static ' ELSE '' END||f.path||':'||o.name||'@'||o.line||'('||o.kind||').'||m.member||CASE WHEN m.is_call=1 THEN '()' ELSE '' END||' is '||CASE WHEN m.awaited=1 THEN 'promise of ' ELSE '' END||CASE WHEN m.is_self=1 THEN 'ITSELF ' ELSE '' END||tf.path||':'||t.name||'@'||t.line||' ('||t.kind||')' FROM member_types m JOIN symbols o ON o.id=m.owner_id JOIN files f ON f.id=o.file_id JOIN symbols t ON t.id=m.type_id JOIN files tf ON tf.id=t.file_id ORDER BY 1"
echo "## constant_types"
sqlite3 $db "SELECT f.path||':'||c.name||' is '||tf.path||':'||t.name||'@'||t.line||' ('||t.kind||')' FROM constant_types c JOIN files f ON f.id=c.file_id JOIN symbols t ON t.id=c.type_id JOIN files tf ON tf.id=t.file_id ORDER BY 1" 2>/dev/null
echo "## chain_reads"
sqlite3 $db "SELECT f.path||' read '||tf.path||':'||ts.name||'@'||ts.line FROM chain_reads r JOIN files f ON f.id=r.from_file_id JOIN symbols ts ON ts.id=r.to_id JOIN files tf ON tf.id=ts.file_id ORDER BY 1"
