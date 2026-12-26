. "$(dirname "$0")/env.sh"
P=$(mktemp -d $TMPDIR/s5-XXXX); cd $P; mkdir -p src sub; echo 'export function alphaBeta(){return 1}' > src/a.ts; echo 'export function gammaDelta(){return 1}' > src/b.ts
echo "=== compareVersions"
node --input-type=module -e "
import { compareVersions as c, buildUpgradeReport } from '$H/build/dist/cli/upgrade-cmd.js';
import { planMcpFile } from '$H/build/dist/cli/setup-mcp.js';
import { NO_INSTALLED_ARTIFACTS as n } from '$H/build/dist/cli/installed-artifacts.js';
console.log('beta.2 vs beta.10 (want <0):', c('1.0.0-beta.2','1.0.0-beta.10'));
console.log(buildUpgradeReport({current:'1.0.0-beta.2',latest:{kind:'version',version:'1.0.0-beta.10'},installKind:'global',packageManager:'npm',currentSchema:'1',indexedSchema:null,chunkCount:null,installed:n}));
const f=v=>({mcpServers:{mast:{command:'npx',args:['-y','@spikedpunch/mast@'+v,'serve']}}});
const s=p=>p.status+' '+p.next.mcpServers.mast.args[1];
console.log('pinned beta.2, running beta.10:', s(planMcpFile(f('1.0.0-beta.2'),'1.0.0-beta.10',false)));
console.log('pinned beta.10, running beta.2:', s(planMcpFile(f('1.0.0-beta.10'),'1.0.0-beta.2',false)));
"
echo "=== init with a write failure vs index"
mast index . >/dev/null
sqlite3 .mast/graph.db "create trigger boom before insert on chunks when new.file_path='src/b.ts' begin select raise(abort,'simulated write failure'); end;"
mast index . 2>&1 | cut -c1-200; echo "index exit ${PIPESTATUS[0]}"
sqlite3 .mast/graph.db "select name from sqlite_master where type='trigger'"
mast init . 2>&1 | cut -c1-200; echo "init exit ${PIPESTATUS[0]}"
sqlite3 .mast/graph.db "drop trigger boom"; mast index . >/dev/null
echo "=== new file, CLI search"; echo 'export function brandNewThing(){return 1}' > src/c.ts; mast search brandNewThing; echo "exit $?"; mast search brandNewThing --json; mast status | grep -E 'stale|unindexed'
echo "=== subfolder"; (cd sub; mast search alphaBeta; echo "exit $?"; echo "{\"cwd\":\"$P/sub\",\"hook_event_name\":\"SessionStart\"}" | mast hook claude session-start; echo; echo "{\"cwd\":\"$P/sub\",\"tool_name\":\"Grep\",\"tool_input\":{\"pattern\":\"x\"}}" | mast hook claude search; echo "[search hook done]"; mast index; ls -a)
echo "=== EPIPE"; mast docs spec | head -1; echo "exit ${PIPESTATUS[0]}"
echo "=== class shell hides method in text"
cat > src/pay.ts <<X
export class PaymentGateway {
  private n = 0;
  refundPayment(paymentId: string) { this.n++; return paymentId; }
}
X
mast index . >/dev/null 2>&1; mast search payment -n 3; mast search payment -n 3 --json | grep -o '"related":[^}]*}'
