#!/bin/zsh
# usage: inc.sh <scenario dir>   scenario has step0/ step1/ ... overlays (path ending .DELETE removes the file)
# after each step: incremental index of work/ into state-inc, full index into state-full-N, diff of the dumps
S=$T/s43
sc=${1:A}; rm -rf $sc/work $sc/state-inc $sc/state-full-*(N) $sc/out; mkdir -p $sc/work $sc/out
n=0
for step in $sc/step*(n); do
  (cd $step && find . -type f) | while read f; do
    if [[ $f == *.DELETE ]]; then rm -f $sc/work/${f%.DELETE}; else mkdir -p $sc/work/${f:h}; cp $step/$f $sc/work/$f; touch -t 2026010100$(printf %02d $((n+1))) $sc/work/$f; fi
  done
  node $S/dist/cli/index.js index $sc/work --incremental --state-dir $sc/state-inc 2>>$sc/out/err | tail -1 >> $sc/out/inc.log || echo "INC INDEX FAILED step $n"
  node $S/dist/cli/index.js index $sc/work --state-dir $sc/state-full-$n >/dev/null 2>>$sc/out/err || echo "FULL INDEX FAILED step $n"
  $S/review/scripts/dump.sh $sc/state-inc > $sc/out/inc-$n.txt; $S/review/scripts/dump.sh $sc/state-full-$n > $sc/out/full-$n.txt
  if diff $sc/out/inc-$n.txt $sc/out/full-$n.txt > $sc/out/diff-$n.txt; then echo "step $n (${step:t}): same  [$(grep -c 'POTENTIAL_CALL' $sc/out/full-$n.txt) calls: $(grep 'use.ts.*POTENTIAL_CALL' $sc/out/full-$n.txt | cut -f2 | grep -v 'di.ts' | tr '\n' ' ')]"; else echo "step $n (${step:t}): DIFFERS (< incremental, > full)"; cat $sc/out/diff-$n.txt; fi
  n=$((n+1))
done
