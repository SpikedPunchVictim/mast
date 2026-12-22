#!/bin/zsh
# usage: fsmonitor.sh <repo-clone> <work>. Is core.fsmonitor one watcher per worktree, and what does status cost with it?
set -u; R=$1; W=$2; mkdir -p $W
git -C $R config core.fsmonitor true
for i in 1 2 3; do git -C $R worktree add -q --detach $W/fs$i HEAD; done
for d in $R $W/fs1 $W/fs2 $W/fs3; do git -C $d status --porcelain >/dev/null; git -C $d status --porcelain >/dev/null; done
sleep 1
for d in $R $W/fs1 $W/fs2 $W/fs3; do echo "$(basename $d): $(git -C $d fsmonitor--daemon status)"; done
echo "daemons holding these trees:"; ps -axo pid,rss,command | grep '[f]smonitor--daemon' | awk '{print "pid",$1,"rss_kb",$2,$3,$4,$5}'
for mode in "-uall" "-unormal" "-uno"; do
perl -MTime::HiRes=time -e '($r,$m)=@ARGV; for(1..7){$s=time; `git --no-optional-locks -C $r status --porcelain=v1 -z $m`; push @t,(time-$s)*1000} @t=sort{$a<=>$b}@t; printf "fsmonitor status %s median %.1f ms max %.1f\n",$m,$t[3],$t[6]' $R $mode 2>/dev/null || true
done
for d in $R $W/fs1 $W/fs2 $W/fs3; do git -C $d fsmonitor--daemon stop; done
for i in 1 2 3; do git -C $R worktree remove --force $W/fs$i; done
git -C $R config --unset core.fsmonitor
