#!/bin/zsh
# M7 live check: a server in the main checkout watches; one in a linked worktree
# (started with --watch) does not, and builds its own index in the worktree.
S=$T/m7live
CLI=<mast>/dist/cli/index.js
export NO_COLOR=1; unset FORCE_COLOR
rm -rf $S/repo $S/wt; mkdir -p $S/repo/src
cd $S/repo && git init -q && echo ".mast/" > .gitignore
echo 'export function a(): number { return 1; }' > src/a.ts
git add -A && git -c user.email=x@y -c user.name=x commit -qm init
git worktree add -q --detach $S/wt HEAD
( sleep 6 ) | node $CLI serve --watch > /dev/null 2> $S/main.err &
( cd $S/wt && sleep 6 ) | (cd $S/wt && node $CLI serve --watch > /dev/null 2> $S/wt.err) &
sleep 5
echo "main stderr: $(tr '\n' '|' < $S/main.err)"
echo "wt   stderr: $(tr '\n' '|' < $S/wt.err)"
echo "wt index: $(ls $S/wt/.mast/graph.db 2>&1)"
echo "wt writer: $(cat $S/wt/.mast/writer.json 2>&1)"
sleep 3
cd $S/repo && git worktree remove --force $S/wt
