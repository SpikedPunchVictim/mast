#!/bin/zsh
# usage: run1.sh <dir>   index dir with dist/ into state-<name> and print edges from use*.ts
d=$1; n=$(basename $d); S=$T/s53
rm -rf $S/state-$n
cd $R && env -u FORCE_COLOR NO_COLOR=1 node dist/cli/index.js index $d --state-dir $S/state-$n >/dev/null 2>&1
node $S/edges.mjs $S/state-$n use
