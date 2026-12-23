#!/bin/zsh
# Runs a command and prints the most memory it and its child processes held together, sampled five times a second.
"$@" & P=$!; M=0
while kill -0 $P 2>/dev/null; do R=$(ps -axo pid=,ppid=,rss= | awk -v p=$P '$1==p||$2==p{s+=$3} END{print int(s/1024)}'); (( R > M )) && M=$R; sleep 0.2; done
wait $P; X=$?; echo "peak memory of the process and its children: $M MB, exit $X"
