#!/bin/zsh
# Throwaway M7 spike: cost of seeding a worktree's index by cloning the main checkout's state.
set -u
T=$T; M=<mast>; CLI=(node $M/dist/cli/index.js); R=$T/nest-ref; W=$T/m7/nest-wt
export NO_COLOR=1; unset FORCE_COLOR
t() { local s=$(perl -MTime::HiRes=time -e 'printf "%.3f", time'); "$@"; local rc=$?; local e=$(perl -MTime::HiRes=time -e 'printf "%.3f", time'); echo "TIME $(( e - s ))s rc=$rc :: $*"; }
rm -rf $T/m7/nest-main $T/m7/nest-wt-clone $T/m7/nest-wt-full
echo "== A full index of main checkout"; t $CLI[@] index $R --state-dir $T/m7/nest-main 2>&1 | tail -3
echo "== B worktree add"; git -C $R worktree remove --force $W 2>/dev/null; t git -C $R worktree add -q $W HEAD --detach
echo "== C clonefile copy of state"; t cp -c -R $T/m7/nest-main $T/m7/nest-wt-clone; du -sh $T/m7/nest-main
echo "== absolute paths of main checkout inside cloned state (text files)"; grep -rl "$R" $T/m7/nest-wt-clone --include='*.json' 2>/dev/null; ls $T/m7/nest-wt-clone
echo "== D incremental catch-up in worktree from clone"; t $CLI[@] index $W --incremental --state-dir $T/m7/nest-wt-clone 2>&1 | tail -3
echo "== E full index of worktree"; t $CLI[@] index $W --state-dir $T/m7/nest-wt-full 2>&1 | tail -3
echo "== F diff D (clone+catch-up) vs E (full)"; node $T/m7/dump.mjs $M/dist $T/m7/nest-wt-clone $T/m7/nest-wt-full
