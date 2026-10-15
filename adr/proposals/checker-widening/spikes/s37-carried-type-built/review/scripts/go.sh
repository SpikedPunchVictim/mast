#!/bin/sh
# usage: go.sh <projectDir> : fresh full index + dump calls from use files + compiler view
S=<scratch>
cd "$1" || exit 1
rm -rf .mast
node <repo>/dist/cli/index.js init . 2>&1 | tail -1
$S/dump.sh .mast/graph.db | grep -v '^CR \|^CT ' 
node $S/who.mjs . ${2:-read}
