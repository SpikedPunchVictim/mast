#!/bin/sh
# usage: cmp.sh <dir> <label>  -- incremental index into .inc, fresh into .fresh-<label>, diff the POTENTIAL_CALL dumps
D=$1; L=$2; T=$T/review38/tools
FLAGS=--incremental $T/idx.sh $D .inc > $D/inc-$L.txt
rm -rf $D/.fresh; $T/idx.sh $D .fresh > $D/fresh-$L.txt
if diff $D/inc-$L.txt $D/fresh-$L.txt > $D/diff-$L.txt; then echo "[$L] SAME ($(wc -l < $D/inc-$L.txt | tr -d ' ') rows)"; else echo "[$L] DIFFERENT (< incremental, > fresh)"; cat $D/diff-$L.txt; fi
