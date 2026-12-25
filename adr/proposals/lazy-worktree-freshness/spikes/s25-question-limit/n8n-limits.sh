#!/bin/zsh
# usage: n8n-limits.sh <n8n checkout> <its index> <folder of builds named bud700 and bud2000>
# As limits.sh, on n8n. Run from the root of mast.
repo=$1; index=$2; builds=$3
f=packages/workflow/src/utils.ts
for turn in "700 1" "2000 1" "2000 2" "700 2"; do set -- ${=turn}
  for c in "export const deepCopy = <T extends ((object | Date)|export const deepCopy = <T extends ((object | Date | RegExp)" "	properties: INodeProperties[],|	properties: readonly INodeProperties[],"; do
    case $c in *deepCopy*) from="export const deepCopy = <T extends ((object | Date)"; to="export const deepCopy = <T extends ((object | Date | RegExp)"; sym=deepCopy;; *) from="	properties: INodeProperties[],"; to="	properties: readonly INodeProperties[],"; sym=updateDisplayOptions;; esac
    echo "== limit $1 run $2 $sym load $(uptime | sed 's/.*averages: //')"
    node eval-suite/ask-after-edit.mjs "$repo" $f "$from" "$to" $sym jsonParse --build "$builds/bud$1" --state "$index" 2>&1 | grep -v '^\[mast\]' | cut -c1-200; done; done
