#!/bin/zsh
# usage: check.sh <case dir>   full index into <case>.state, then compare call edges with the compiler
S=$T/s43
c=${1:A}; st=$c.state; rm -rf $st
node $S/dist/cli/index.js index $c --state-dir $st >/dev/null 2>$st.err || { echo INDEX FAILED; cat $st.err; }
node $S/review/scripts/probe.mjs $R $c > $c.probe 2> $c.diag
grep -c . $c.diag | read n; [[ $n != 0 ]] && { echo "## DIAGNOSTICS"; cat $c.diag; }
echo "## member_types ARG"; $S/review/scripts/dump.sh $st | grep ARG
echo "## mast call edges vs compiler (file ${2:-src/use.ts})"
sqlite3 -separator ' ' $st/graph.db "SELECT ff.path||':'||e.call_line, tf.path, ts.line, ts.name, fs.name FROM edges e JOIN symbols fs ON fs.id=e.from_id JOIN files ff ON ff.id=fs.file_id JOIN symbols ts ON ts.id=e.to_id JOIN files tf ON tf.id=ts.file_id WHERE e.edge_type='POTENTIAL_CALL' AND ff.path LIKE '%${2:-use}%' ORDER BY fs.line, 1" | while read site tf tl tn fn; do
  if grep -q "^$site	$tf:[^	]*@${tl}[?a-z]*	" $c.probe; then v=ok; else v="WRONG? compiler: $(grep "^$site	" $c.probe | cut -f2 | tr '\n' ' ')"; fi
  echo "$fn  $site -> $tf:$tn@$tl  $v"
done
