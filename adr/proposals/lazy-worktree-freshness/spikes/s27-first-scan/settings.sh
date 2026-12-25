#!/bin/zsh
# usage: S=<scratch folder> settings.sh <repo> <turns, of wal nosync mem memcache>...
# Full indexes with other database settings. $S/bulk is a build whose dist/graph/db.js runs the pragmas in $BULK,
# separated by ;, in place of journal_mode = WAL.
repo=$1; shift; i=0
for v in $@; do i=$((i+1)); case $v in wal) b="journal_mode = WAL";; nosync) b="journal_mode = WAL;synchronous = OFF";; mem) b="journal_mode = MEMORY;synchronous = OFF";; memcache) b="journal_mode = MEMORY;synchronous = OFF;cache_size = -262144";; esac
  st=$S/bulkst-$(basename $repo)-$i-$v; l=$(uptime | sed 's/.*averages: //')
  BULK=$b /usr/bin/time -l node $S/bulk/dist/cli/index.js index $repo --state-dir $st > $st.log 2>&1
  echo "$v  $(grep -aE ' real ' $st.log | sed 's/  */ /g')  peak $(( $(grep -a 'maximum resident' $st.log | awk '{print $1}') / 1048576 )) MB  load $l  $(grep -a files: $st.log | cut -c1-60)"; done
