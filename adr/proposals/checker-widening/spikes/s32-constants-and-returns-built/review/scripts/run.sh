#!/bin/zsh
# usage: run.sh <project name>  -- index with base and new, dump, probe, compare
S=$S
p=$1
rm -rf $S/st-$p-base $S/st-$p-new
node $S/base/dist/cli/index.js index $S/$p --state-dir $S/st-$p-base > $S/$p.base.log 2>&1
node $S/new/dist/cli/index.js index $S/$p --state-dir $S/st-$p-new > $S/$p.new.log 2>&1
$S/scripts/dump.sh $S/st-$p-base > $S/$p.base.dump
$S/scripts/dump.sh $S/st-$p-new > $S/$p.new.dump
node $S/scripts/probe.mjs $R $S/$p > $S/$p.tsc.out 2> $S/$p.tsc.err
node $S/scripts/compare.mjs $S/$p.base.dump $S/$p.tsc.out $S/$p > $S/$p.base.cmp
node $S/scripts/compare.mjs $S/$p.new.dump $S/$p.tsc.out $S/$p > $S/$p.new.cmp
echo "edges base: $(grep -c POTENTIAL_CALL $S/$p.base.dump) new: $(grep -c POTENTIAL_CALL $S/$p.new.dump)"
echo "MAST-ONLY base: $(grep -c '^MAST-ONLY' $S/$p.base.cmp) new: $(grep -c '^MAST-ONLY' $S/$p.new.cmp)"
