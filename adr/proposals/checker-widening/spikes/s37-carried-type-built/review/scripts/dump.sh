#!/bin/sh
# usage: dump.sh <graph.db>  -> edges + stored rows, sorted
DB="$1"
sqlite3 "$DB" "
SELECT DISTINCT e.edge_type||' ['||COALESCE(e.resolution,'')||'] '||ff.path||':'||fs.name||' -> '||tf.path||':'||ts.name
 FROM edges e JOIN symbols fs ON fs.id=e.from_id JOIN files ff ON ff.id=fs.file_id JOIN symbols ts ON ts.id=e.to_id JOIN files tf ON tf.id=ts.file_id
 WHERE e.edge_type IN ('POTENTIAL_CALL','EXTENDS','IMPLEMENTS') ORDER BY 1;
SELECT 'MADE '||f.path||':'||c.name||' x'||c.is_exported||' by '||mf.path||':'||m.name||' for '||tf.path||':'||t.name
 FROM made_constants c JOIN files f ON f.id=c.file_id JOIN symbols m ON m.id=c.maker_id JOIN files mf ON mf.id=m.file_id JOIN symbols t ON t.id=c.type_id JOIN files tf ON tf.id=t.file_id ORDER BY 1;
SELECT 'MT '||of.path||':'||o.name||'.'||m.member||' s'||m.is_static||' c'||m.is_call||' a'||m.awaited||' self'||m.is_self||' arg='||COALESCE(m.argument,'-')||' targ='||COALESCE(m.type_argument,'-')||' -> '||tf.path||':'||t.name
 FROM member_types m JOIN symbols o ON o.id=m.owner_id JOIN files of ON of.id=o.file_id JOIN symbols t ON t.id=m.type_id JOIN files tf ON tf.id=t.file_id ORDER BY 1;
SELECT 'CT '||f.path||':'||c.name||' -> '||COALESCE((SELECT tf.path||':'||t.name FROM symbols t JOIN files tf ON tf.id=t.file_id WHERE t.id=c.type_id),'null') FROM constant_types c JOIN files f ON f.id=c.file_id ORDER BY 1;
SELECT 'CR '||f.path||' reads '||tf.path||':'||t.name FROM chain_reads r JOIN files f ON f.id=r.from_file_id JOIN symbols t ON t.id=r.to_id JOIN files tf ON tf.id=t.file_id ORDER BY 1;
"
