. "$(dirname "$0")/env.sh"
P=$(mktemp -d $TMPDIR/s4-XXXX); cd $P; echo 'export function alphaBeta(){return 1}' > a.ts; mast index . >/dev/null
S="sqlite3 .mast/graph.db"
for i in 1 2 3; do mast search alphaBeta >/dev/null; mast query mast_signature '{"symbol":"alphaBeta"}' >/dev/null; done
echo "after 6 CLI calls: raw=$($S 'select count(*) from metrics') daily=$($S 'select count(*) from metrics_daily')"
mast metrics
cat > seed.mjs <<JS
import { recordToolCall } from '$H/build/dist/telemetry/metrics.js';
import { openDatabase } from '$H/build/dist/graph/db.js';
const db=openDatabase('$P/.mast');
for(let i=0;i<6;i++) await recordToolCall(db,{toolName:'mast_search',tokensReturned:100,tokensFullFileBound:1000,durationMs:5,sessionId:'s',status:'ok'});
await db.destroy();
JS
node seed.mjs; mast metrics | head -3
cp .mast/graph.db save.db
for k in abc '' -3 0; do rm -f .mast/graph.db-*; cp save.db .mast/graph.db; echo "[--rollup --keep-days '$k']"; mast metrics --rollup "--keep-days=$k"; echo "exit $? raw left=$($S 'select count(*) from metrics')"; done
rm -f .mast/graph.db-*; cp save.db .mast/graph.db
$S "update metrics set call_timestamp=call_timestamp-10*86400; update metrics_daily set day=date('now','-10 days')"
echo "--- before rollup, --since 30d"; mast metrics --since 30d | head -3
mast metrics --rollup; echo "--- after, --since 30d"; mast metrics --since 30d; $S "select * from metrics_daily"
mast query mast_efficiency '{"scope":"global","since_minutes":43200}' --json | cut -c1-240
mast docs spec | wc -c; mast docs spec | (sleep 1; wc -c)
