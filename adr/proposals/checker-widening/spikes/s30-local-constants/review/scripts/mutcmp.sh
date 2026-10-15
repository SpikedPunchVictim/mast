#!/bin/zsh
# usage: mutcmp.sh <id>...  -> per mutant: POTENTIAL_CALL edges that differ from the unmutated build on p1..p4
S=$T/s32-review
for id in $@; do
  echo "### $id"
  for p in p1 p2 p3 p4; do
    rm -rf $S/st-mut; out=$(node $S/mutbuilds/$id/dist/cli/index.js index $S/$p --state-dir $S/st-mut 2>&1 | tail -2)
    if [[ ! -f $S/st-mut/graph.db ]]; then echo "  $p: INDEX FAILED: ${out[1,300]}"; continue; fi
    if ! print -r -- "$out" | grep -q 'indexed'; then echo "  $p: index output: ${out[1,300]}"; fi
    $S/scripts/dump.sh $S/st-mut | grep POTENTIAL_CALL > $S/mutbuilds/$id/$p.dump
    grep POTENTIAL_CALL $S/$p.new.dump > $S/tmpdir/ref.dump
    diff $S/tmpdir/ref.dump $S/mutbuilds/$id/$p.dump | grep '^[<>]' | sed "s/^</  $p only-unmutated:/; s/^>/  $p only-mutant:   /" | cut -c1-200
  done
done
