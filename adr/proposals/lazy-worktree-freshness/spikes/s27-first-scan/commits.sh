#!/bin/zsh
# usage: S=<scratch folder> commits.sh <repo> <turns>...
# How often to commit in a full index: c1, c64, c100000 (batches of 16 files), with -small for the usual cache.
# With wal in front: today's journal and cache. $S/bulk is a build whose populate.js commits every $COMMIT_EVERY batches,
# and once more before linking and after it.
repo=$1; shift; i=0; export LINKS_AT_ONCE=16
for v in $@; do i=$((i+1)); export BULK="journal_mode = MEMORY;synchronous = OFF;cache_size = -262144"; case $v in *small) export BULK="journal_mode = MEMORY;synchronous = OFF";; wal*) export BULK="journal_mode = WAL";; esac
  n=${v#wal}; n=${n#c}; n=${n%-small}; export COMMIT_EVERY=${n:-1}; st=$S/bulkst-$(basename $repo)-e$i-$v; l=$(uptime | sed 's/.*averages: //')
  /usr/bin/time -l node $S/bulk/dist/cli/index.js index $repo --state-dir $st > $st.log 2>&1
  echo "$v  $(grep -aE ' real ' $st.log | sed 's/  */ /g')  peak $(( $(grep -a 'maximum resident' $st.log | awk '{print $1}') / 1048576 )) MB  load $l  $(grep -a files: $st.log | cut -c1-40)$(grep -aiE 'error' $st.log | head -2 | cut -c1-200)"; done
