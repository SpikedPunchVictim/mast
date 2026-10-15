#!/bin/sh
# s37: what the carried-type rule stores and reads on a checkout it was not shaped on.
#
#   other-corpus.sh <mast repo> <scratch dir> <dir of checkouts> <name>
#
# The tracked files of `<dir of checkouts>/<name>` at HEAD are written to
# `<scratch>/corp/<name>` with `git archive` (the checkout itself is only read) and indexed
# with the repo's `dist/` into `<scratch>/state/<name>`. There is no scorecard for these: the
# counts are of rows, and the edges printed are for reading by hand against the source.
# Writes under <scratch> only; prints to stdout.
set -u
R=$1; T=$2; SRC=$3; name=$4
mkdir -p "$T/corp" "$T/state"
if [ ! -d "$T/corp/$name" ]; then
  mkdir -p "$T/corp/$name"
  git -C "$SRC/$name" archive HEAD | tar -x -C "$T/corp/$name"
fi
echo "$name $(git -C "$SRC/$name" rev-parse --short HEAD)"
node "$R/dist/cli/index.js" index "$T/corp/$name" --state-dir "$T/state/$name" > "$T/$name-index.log" 2>&1
db="$T/state/$name/graph.db"
q() { echo "-- $1"; sqlite3 "$db" "$2"; }
q 'functions stored as returning a generic type that carries their type parameter' \
  "SELECT count(*) FROM member_types WHERE type_argument IS NOT NULL AND argument IS NULL"
q 'members stored as returning what an argument carries' \
  "SELECT count(*) FROM member_types WHERE type_argument IS NOT NULL AND argument IS NOT NULL"
q 'those members' \
  "SELECT f.path || ':' || o.name || m.member || ' argument ' || m.argument || ' as ' || t.name || ' at ' || m.type_argument FROM member_types m JOIN symbols o ON o.id = m.owner_id JOIN files f ON f.id = o.file_id JOIN symbols t ON t.id = m.type_id WHERE m.type_argument IS NOT NULL AND m.argument IS NOT NULL ORDER BY 1 LIMIT 40"
q 'made constants' "SELECT count(*) FROM made_constants"
q 'made constants by the function that made them' \
  "SELECT count(*), f.path || ':' || s.name FROM made_constants c JOIN symbols s ON s.id = c.maker_id JOIN files f ON f.id = s.file_id GROUP BY 2 ORDER BY 1 DESC LIMIT 15"
q 'files whose walk read the row of a function that made a constant' \
  "SELECT count(DISTINCT r.from_file_id) FROM chain_reads r WHERE r.to_id IN (SELECT maker_id FROM made_constants)"
q 'call edges from those files to a method of a type a constant was made for (an upper bound: other rules reach such methods too)' \
  "SELECT count(*) FROM edges e JOIN symbols a ON a.id = e.from_id JOIN symbols b ON b.id = e.to_id WHERE e.edge_type = 'POTENTIAL_CALL' AND a.file_id IN (SELECT r.from_file_id FROM chain_reads r WHERE r.to_id IN (SELECT maker_id FROM made_constants)) AND b.id IN (SELECT o.to_id FROM edges o WHERE o.edge_type = 'PARENT_OF' AND o.from_id IN (SELECT type_id FROM made_constants))"
q 'twenty of them, every 50th by caller' \
  "SELECT fa.path || ':' || e.call_line || ' ' || a.name || ' > ' || fb.path || ':' || p.name || '.' || b.name FROM edges e JOIN symbols a ON a.id = e.from_id JOIN symbols b ON b.id = e.to_id JOIN edges o ON o.to_id = b.id AND o.edge_type = 'PARENT_OF' JOIN symbols p ON p.id = o.from_id JOIN files fa ON fa.id = a.file_id JOIN files fb ON fb.id = b.file_id WHERE e.edge_type = 'POTENTIAL_CALL' AND a.file_id IN (SELECT r.from_file_id FROM chain_reads r WHERE r.to_id IN (SELECT maker_id FROM made_constants)) AND b.id IN (SELECT o.to_id FROM edges o WHERE o.edge_type = 'PARENT_OF' AND o.from_id IN (SELECT type_id FROM made_constants)) AND e.rowid % 50 = 0 ORDER BY 1 LIMIT 20"
rm -rf "$T/state/$name"
