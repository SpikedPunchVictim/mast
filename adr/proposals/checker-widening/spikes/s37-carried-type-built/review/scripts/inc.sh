#!/bin/sh
# usage: inc.sh <projectDir> <label> : incremental index, then compare the graph with a fresh full index of a copy
S=<scratch>
M=<repo>/dist/cli/index.js
D="$1"; cd "$D" || exit 1
node $M index --incremental . >/dev/null 2>inc.err || { echo "INC FAILED"; cat inc.err; }
$S/dump.sh .mast/graph.db > $S/_inc.txt
rm -rf $S/_fresh; mkdir $S/_fresh; (tar cf - --exclude .mast --exclude out.txt --exclude inc.err . | (cd $S/_fresh && tar xf -))
(cd $S/_fresh && node $M init . >/dev/null 2>&1 && $S/dump.sh .mast/graph.db > $S/_full.txt)
rm -rf $S/_fresh
if diff $S/_inc.txt $S/_full.txt > $S/_diff.txt; then echo "== $2: SAME ($(grep -c '' $S/_full.txt) lines; use edges: $(grep 'use.ts' $S/_full.txt | grep POTENTIAL | grep -v 'get$' | sed 's/.*use.ts://' | tr '\n' ';'))"; else echo "== $2: MISMATCH (< incremental, > full)"; cat $S/_diff.txt; fi
