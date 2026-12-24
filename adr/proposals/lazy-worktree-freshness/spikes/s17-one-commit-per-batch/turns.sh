#!/bin/zsh
# usage: zsh turns.sh <repo> <new folder for the indexes> <build>...
# Runs `mast index` from scratch with each build in turn, never two at once (X-15's trap). Name the builds in the
# order a b b a, so that a machine growing busier does not favour one. A build is a folder with dist/ in it.
R=$1; O=$2; shift 2; mkdir $O || exit 1; i=0
for b in $@; do
  i=$((i+1))
  /usr/bin/time -l node $b/dist/cli/index.js index $R --state-dir $O/$i > $O/out 2> $O/err
  awk -v n="${b:t}" '/real/{r=$1;u=$3;s=$5} /maximum resident/{m=$1/1048576} END{printf "%s wall %.1f user %.1f sys %.1f peak %d MB\n",n,r,u,s,m}' $O/err
  grep -E 'ERROR|WARN' $O/err | head -3
done; uptime
