#!/bin/sh
# usage: edges.sh <graph.db> <file-suffix>   -> edges from a file's symbols
sqlite3 "$1" "select s.name, '->', t.name, e.resolution from edges e join symbols s on s.id=e.from_id join symbols t on t.id=e.to_id where e.edge_type='POTENTIAL_CALL' and s.file_id=(select id from files where path like '%$2') order by s.line, t.name"
