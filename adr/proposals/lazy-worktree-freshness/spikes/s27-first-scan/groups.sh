#!/bin/zsh
# usage: S=<scratch folder> groups.sh <repo> <turns, of base links links-files late, joined by ->...
# Bigger link batches, bigger write batches, and three secondary indexes made after the files are written.
repo=$1; shift; i=0; export BULK="journal_mode = MEMORY;synchronous = OFF;cache_size = -262144"
for v in $@; do i=$((i+1)); unset LINKS_AT_ONCE FILES_AT_ONCE LATE_INDEXES; case $v in *links*) export LINKS_AT_ONCE=1024;; esac; case $v in *files*) export FILES_AT_ONCE=128;; esac; case $v in *late*) export LATE_INDEXES=1;; esac
  st=$S/bulkst-$(basename $repo)-b$i-$v; l=$(uptime | sed 's/.*averages: //')
  /usr/bin/time -l node $S/bulk/dist/cli/index.js index $repo --state-dir $st > $st.log 2>&1
  echo "$v  $(grep -aE ' real ' $st.log | sed 's/  */ /g')  peak $(( $(grep -a 'maximum resident' $st.log | awk '{print $1}') / 1048576 )) MB  load $l  $(grep -a files: $st.log | cut -c1-40) $(grep -a 'late' $st.log)"; done
