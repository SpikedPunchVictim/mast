# usage: zsh rewrite.sh <repo> <build a> <state a> <build b> <state b> <every nth file> [rounds]
# Appends a line to every nth .ts file, runs each build's incremental index in turn, puts the files back and
# runs them again, the other one first. Two builds at the same time wait for one disk and end together.
R=$1; one() { ( TIMEFMT="$1  wall %E  user %U  sys %S"; time node $2/dist/cli/index.js index $R --incremental --state-dir $3 ) 2>&1 | grep -E 'wall|files:' | cut -c1-90 | paste - -; }
[ -z "$(git -C $R status --porcelain)" ] || { echo "repo not clean"; exit 1; }
for i in $(seq ${7:-1}); do
  git -C $R ls-files '*.ts' | awk "NR%$6==7" | while read -r f; do print "\nexport const mastProbe$i = 1;" >> $R/$f; done
  one a $2 $3; one b $4 $5
  git -C $R checkout -q -- .
  one b $4 $5; one a $2 $3
done
