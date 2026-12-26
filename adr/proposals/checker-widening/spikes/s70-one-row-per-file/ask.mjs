import { spawn } from 'node:child_process'; const [, , dist, repo, ...syms] = process.argv;
const s = spawn('node', [dist + '/cli/index.js', 'serve', '--no-watch', ...(process.env.STATE ? ['--state-dir', process.env.STATE] : [])], { cwd: repo, stdio: ['pipe', 'pipe', 'ignore'] }); let b = '', id = 0; const w = new Map();
s.stdout.on('data', (d) => { b += d; let i; while ((i = b.indexOf('\n')) >= 0) { const l = b.slice(0, i); b = b.slice(i + 1); try { const m = JSON.parse(l); w.get(m.id)?.(m); } catch {} } });
const rpc = (method, params) => new Promise((r) => { w.set(++id, r); s.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'spike', version: '0' } });
for (const symbol of syms) { const r = await rpc('tools/call', { name: 'mast_callers', arguments: { symbol } }); const t = r.result.content[0].text; try { const j = JSON.parse(t); console.log(symbol, JSON.stringify(j.summary), 'first caller', JSON.stringify((j.verified_callers ?? j.callers ?? [])[0])); } catch { console.log(symbol, t.slice(0, 300)); } }
s.stdin.end(); setTimeout(() => { s.kill(); process.exit(0); }, 3000);
