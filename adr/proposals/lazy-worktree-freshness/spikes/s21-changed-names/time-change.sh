# usage: time-change.sh <mast A> <mast B> <repo> <index> <index of B> <file> <sed expression that changes a declaration> <work dir>
# Changes one declaration and indexes, then undoes it and indexes; A B B A, each on its own copy of its index.
i=0; for side in A B B A; do i=$((i+1)); if [ $side = A ]; then M=$1; I=$4; else M=$2; I=$5; fi
  mkdir -p $8/$i; cp -c $I/graph.db $I/index.json $I/file_manifest.json $8/$i/
  sed -i '' "$7" $3/$6; [ -n "$(git -C $3 status --short)" ] || { echo 'the edit changed nothing'; exit 1; }
  for way in change undo; do
    [ $way = undo ] && git -C $3 checkout -q -- $6
    ( TIMEFMT='wall %E user %U'; time node $M/dist/cli/index.js index $3 --incremental --state-dir $8/$i ) 2>&1 | grep -E 're_res|files:|wall' | tr '\n' ' ' | sed "s/^/$side $way /"; echo
  done; done
