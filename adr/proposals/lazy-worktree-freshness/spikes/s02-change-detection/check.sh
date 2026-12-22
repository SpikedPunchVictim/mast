#!/bin/zsh
# usage: check.sh <mast-dir> <scratch>. Which edits does today's mtime rule miss, and what does git status say about each?
set -u; M=$1; R=$2/detect; rm -rf $R; mkdir -p $R/src; cd $R; export NO_COLOR=1; unset FORCE_COLOR
git init -q; echo '.mast/' > .gitignore
print 'export function alphaOne() { return true; }' > src/a.ts
print 'export function betaOne() { return true; }' > src/b.ts
git add -A; git -c user.name=x -c user.email=x@x commit -qm x
I() { node $M/dist/cli/index.js index . --incremental --state-dir .mast 2>&1 | grep files: }
Q() { node $M/dist/cli/index.js search "$1" . 2>/dev/null | grep -c "$1" }
node $M/dist/cli/index.js index . --state-dir .mast 2>&1 | grep files:
echo "== 1 same size, mtime restored (stands for a same-tick edit)"
touch -r src/a.ts ref; print 'export function alphaTwo() { return null; }' > src/a.ts; touch -r ref src/a.ts; rm ref
git status --porcelain; I; echo "hits alphaTwo: $(Q alphaTwo)  alphaOne: $(Q alphaOne)"
echo "== 2 different content, OLDER mtime (cp -p, mv, tar, rsync -t)"
print 'export function betaTwoLonger() { return 12345; }' > src/b.ts; touch -t 202001010000 src/b.ts
git status --porcelain; I; echo "hits betaTwoLonger: $(Q betaTwoLonger)  betaOne: $(Q betaOne)"
echo "mast status:"; node $M/dist/cli/index.js status . --state-dir .mast 2>&1 | grep -iE 'stale|fresh|changed' | head -5
echo "== 3 a new directory of two files"
mkdir -p src/newdir; print 'export const n1 = 1' > src/newdir/one.ts; print 'export const n2 = 1' > src/newdir/two.ts
echo "-unormal:"; git status --porcelain --untracked-files=normal; echo "-uall:"; git status --porcelain --untracked-files=all
