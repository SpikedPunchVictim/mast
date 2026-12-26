. "$(dirname "$0")/env.sh"
P=$(mktemp -d $TMPDIR/s3-XXXX); cd $P; echo 'export function alphaBeta(){return 1}' > a.ts; mast index . 
S="sqlite3 .mast/graph.db"
echo "=== F: CLI calls recorded raw vs daily"
for i in 1 2 3 4 5 6; do mast search alphaBeta >/dev/null; done; mast query mast_signature '{"symbol_name":"alphaBeta"}' >/dev/null
$S "select 'raw',count(*) from metrics; select 'daily',coalesce(sum(calls),0) from metrics_daily;"
$S "select tool_name,args_json from metrics limit 1"
echo "=== G: keep-days values"
mast metrics --rollup --keep-days abc; echo "exit $?"; $S "select 'raw',count(*) from metrics"
mast metrics --vacuum --keep-days abc 2>&1 | head -6; echo "exit ${PIPESTATUS[0]}"
cp .mast/graph.db save.db
mast metrics --rollup --keep-days ''; echo "exit $?"; $S "select 'raw',count(*) from metrics"
cp save.db .mast/graph.db
mast metrics --rollup --keep-days -3; echo "exit $?"; $S "select 'raw',count(*) from metrics"
cp save.db .mast/graph.db
echo "=== H: --json with rollup"; mast metrics --rollup --json
echo "=== I: bad since"; mast metrics --since 1w 2>&1 | head -5; echo "exit ${PIPESTATUS[0]}"
echo "=== J: rolled-up history unreadable"
$S "update metrics set call_timestamp=call_timestamp-10*86400; update metrics_daily set day=date('now','-10 days')"
mast metrics --since 30d | head -4; mast metrics --rollup; mast metrics --since 30d; $S "select * from metrics_daily"
mast query mast_efficiency '{"scope":"global","since_minutes":43200}' --json | head -c 300; echo
echo "=== K: status not initialised"; mkdir n; mast status n >/dev/null; echo "text exit $?"; mast status n --json >/dev/null; echo "json exit $?"
echo "=== L: big lock-metrics"
node -e 'const fs=require("fs");let s="";for(let i=0;i<200000;i++)s+=JSON.stringify({kind:"released",type:"structure",caller:"x",holdMs:1,timestamp:1})+"\n";fs.writeFileSync(".mast/lock-metrics.jsonl",s)'
mast metrics --locks 2>&1 | head -5; echo "exit ${PIPESTATUS[0]}"
echo "=== M: broken metrics table"
$S "drop table metrics_daily"; mast search alphaBeta | head -1; mast metrics | head -3
echo "=== N: long queries"
for n in 200 2000 20000; do Q=$(node -e "console.log(Array.from({length:$n},(_,i)=>'wordy'+i).join(' ')+' alphaBeta')"); /usr/bin/time -p node $H/build/dist/cli/index.js search "$Q" 2>&1 | grep -v '^   ' | cut -c1-200 | head -4; done
echo "=== O: pipe"; mast docs spec | wc -c; mast docs spec | head -1; wc -c < $H/build/MAST_SPEC.md
