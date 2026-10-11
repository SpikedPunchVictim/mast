#!/bin/zsh
# usage: run.sh <proj>  -> <proj>.new.dump, .head.dump, .tsc.out, .new.cmp, .head.cmp
S=$T/s32-review
p=$1; n=${p:t}
rm -rf $S/st-$n-new $S/st-$n-head
node $S/new/dist/cli/index.js index $p --state-dir $S/st-$n-new | tail -1
node $S/base/dist/cli/index.js index $p --state-dir $S/st-$n-head | tail -1
$S/scripts/dump.sh $S/st-$n-new > $S/$n.new.dump; $S/scripts/dump.sh $S/st-$n-head > $S/$n.head.dump
node $S/scripts/probe2.mjs $T/s32-review/new $p > $S/$n.tsc.out
node $S/scripts/compare.mjs $S/$n.new.dump $S/$n.tsc.out $p > $S/$n.new.cmp
node $S/scripts/compare.mjs $S/$n.head.dump $S/$n.tsc.out $p > $S/$n.head.cmp
echo "mast-only: new $(grep -c MAST-ONLY $S/$n.new.cmp) head $(grep -c MAST-ONLY $S/$n.head.cmp); tsc call sites $(wc -l < $S/$n.tsc.out)"
