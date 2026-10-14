#!/bin/sh
# Index each corpus with the repo's dist/ and score it; compare with the cards of db3028b in s63 (the build before stage 9b).
set -u
T=${T:?a scratch directory holding the corpus copies and s63/}; R=${R:?the repository root}; O=$T/s64
S=$R/adr/proposals/checker-widening/spikes
idx() { node $R/dist/cli/index.js index "$1" --state-dir "$O/state-$2" > "$O/$2-index.log" 2>&1; echo "$2 index exit $?"; }
card() { # name root tsconfig state extra...
  name=$1; root=$2; tsconfig=$3; state=$4; shift 4
  node --max-old-space-size=12000 $R/eval-suite/graph-scorecard.mjs run --root "$root" --tsconfig "$tsconfig" --db "$O/state-$state/graph.db" "$@" --label "stage 9b" --out "$O/$name.json" > "$O/$name.log" 2>&1; echo "$name card exit $?"
}
cmp() { node $R/eval-suite/graph-scorecard.mjs compare "$T/s63/$1.json" "$O/$1.json" > "$O/$1-compare.txt" 2>&1; echo "$1 compare exit $?"; }

idx $R/eval-suite/fixtures/resolver-shapes shapes
card shapes $R/eval-suite/fixtures/resolver-shapes tsconfig.json shapes --workspace-src; cmp shapes; rm -rf $O/state-shapes
idx $R mast
card mast $R tsconfig.json mast; cmp mast; rm -rf $O/state-mast
idx $T/nest-ref nest
card nest $T/nest-ref tsconfig.json nest; cmp nest; rm -rf $O/state-nest
idx $T/n8n-ref n8n
card n8n-cli $T/n8n-ref packages/cli/tsconfig.json n8n --prefix packages/cli/ --workspace-src; cmp n8n-cli
card n8n-core $T/n8n-ref packages/core/tsconfig.json n8n --prefix packages/core/ --workspace-src; cmp n8n-core
mkdir -p $O/work-n8n
node $S/s1-cost-yield/run.mjs $T/n8n-ref $O/state-n8n/graph.db $O/work-n8n $O/n8n-80.json --workspace-src --skip . > $O/n8n-80.log 2>&1; echo "n8n-80 exit $?"
rm -rf $O/state-n8n $O/work-n8n
idx $T/vscode-ref vscode
card vscode $T/vscode-ref src/tsconfig.json vscode
rm -rf $O/state-vscode
node --max-old-space-size=12000 $S/s16-interface-method-rows/analyse.mjs $T/s63/vscode.json $O/vscode.json > $O/vscode-analysis.txt 2>&1; echo "vscode analysis exit $?"
echo ALLDONE
