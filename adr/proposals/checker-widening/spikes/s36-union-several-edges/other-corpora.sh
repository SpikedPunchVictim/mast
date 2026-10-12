#!/bin/sh
# s36: the guard rules of s23 on corpora they were not shaped on.
#
#   other-corpora.sh <mast repo> <scratch dir> <dir of checkouts> <name>...
#
#   e.g.  sh other-corpora.sh $R $T/s36 $HOME/temp/enterprise-apps backstage strapi langchainjs
#
# For each name: the tracked files of `<dir of checkouts>/<name>` at HEAD are written to
# `<scratch>/corp/<name>` with `git archive` (the checkout itself is only read), indexed with
# the repo's `dist/` into `<scratch>/state/<name>`, and given to s23's `union-receivers.mjs`
# as one program over every indexed TypeScript file, then to s23's `narrowing.mjs`.
#
# There is no scorecard for these, so the card given is an empty one and the Q4 lines of the
# summaries (lacking pairs matched) say nothing. No `node_modules` is copied: a type from a
# package is `any` to the compiler here, and a union with such a member is not counted.
#
# Writes under <scratch> only: out/<name>.json, out/<name>-summary.txt,
# out/<name>-sites.jsonl.gz, out/<name>-narrowing.json.
set -u
R=$1; T=$2; SRC=$3; shift 3
S="$R/adr/proposals/checker-widening/spikes/s23-union-receivers"
mkdir -p "$T/corp" "$T/state" "$T/out"
printf '{"items":{"edge: POTENTIAL_CALL":{"agree":[],"lacks":[]}}}\n' > "$T/empty-card.json"
for name in "$@"; do
  if [ ! -d "$T/corp/$name" ]; then
    mkdir -p "$T/corp/$name"
    git -C "$SRC/$name" archive HEAD | tar -x -C "$T/corp/$name"
  fi
  echo "$name $(git -C "$SRC/$name" rev-parse --short HEAD)" >> "$T/out/commits.txt"
  node "$R/dist/cli/index.js" index "$T/corp/$name" --state-dir "$T/state/$name" > "$T/out/$name-index.log" 2>&1
  config=tsconfig.json
  rm -rf "$T/scr-$name"
  node --max-old-space-size=14000 "$S/union-receivers.mjs" "$T/corp/$name" "$T/state/$name/graph.db" --single "$config" "$T/empty-card.json" "$T/scr-$name" "$T/out" "$name" > "$T/out/$name-run.log" 2>&1
  echo "$name union-receivers exit $?" >> "$T/out/exits.txt"
  if [ -f "$T/scr-$name/sites.jsonl" ]; then
    gzip -c "$T/scr-$name/sites.jsonl" > "$T/out/$name-sites.jsonl.gz"
    node "$S/narrowing.mjs" "$T/corp/$name" "$T/out/$name-sites.jsonl.gz" "$T/out/$name-narrowing.json" > /dev/null 2>> "$T/out/$name-run.log"
    echo "$name narrowing exit $?" >> "$T/out/exits.txt"
  fi
  rm -rf "$T/state/$name"
done
echo ok > "$T/out/other-done"
