#!/bin/sh
# usage: idx.sh <dir> [state-subdir] [cli]
D=$1; ST=${2:-.state}; CLI=${3:-$REPO/dist/cli/index.js}
node $CLI index $D $FLAGS --state-dir $D/$ST >/dev/null 2>$D/$ST.err || { echo INDEX FAILED; tail -5 $D/$ST.err; }
sqlite3 $D/$ST/graph.db "select ff.path||':'||f.name||' -> '||tf.path||':'||t.name||' one_of='||coalesce(e.one_of,'-')||' res='||coalesce(e.resolution,'-')||' line='||coalesce(e.call_line,'-') from edges e join symbols f on f.id=e.from_id join symbols t on t.id=e.to_id join files ff on ff.id=f.file_id join files tf on tf.id=t.file_id where e.edge_type='POTENTIAL_CALL' order by 1"
