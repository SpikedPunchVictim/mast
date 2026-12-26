#!/bin/zsh
# usage: limits.sh <vscode checkout> <its index> <folder of builds named bud700, bud2000, bud4000>
# Each build is the same mast with WAITING_FILES_BUDGET_MS changed in dist/. Run from the root of mast.
# Two edits to a widely used file, asked about straight after, with the limits in turns: a b c c b a.
file=src/vs/base/common/resources.ts
for turn in "700 1" "2000 1" "4000 1" "4000 2" "2000 2" "700 2"; do set -- "$1" "$2" "$3" ${=turn}
  for c in "extname(resource: URI): string {|extname(resource: URI, lower?: boolean): string {|ExtUri.extname" "joinPath(resource: URI, ...pathFragment: string[]): URI {|joinPath(resource: URI, ...pathFragment: readonly string[]): URI {|ExtUri.joinPath"; do
    p=("${(@s:|:)c}"); echo "== limit $4 run $5 ${p[3]} $(uptime | sed 's/.*averages: /load /')"
    node eval-suite/ask-after-edit.mjs "$1" $file "$p[1]" "$p[2]" $p[3] ExtUri.basename --build "$3/bud$4" --state "$2" 2>&1 | grep -v '^\[mast\]'
  done
done
