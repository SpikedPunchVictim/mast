// Candidate fixes, tried outside the product code.
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const H = process.env.H;
const require = createRequire(H + '/repo/package.json');
const Database = require('better-sqlite3');
const db = new Database(':memory:');
db.exec("create virtual table t using fts5(c, tokenize='trigram'); create virtual table u using fts5(c, tokenize='unicode61')");
for (const x of ['function 請求書作成(){}', 'const текст = 1', 'function café(){}', 'function id(){}', 'function größeBerechnen(){}']) { db.prepare('insert into t values(?)').run(x); db.prepare('insert into u values(?)').run(x); }
const terms = (q) => (q.match(/[\p{L}\p{N}\p{M}_]+/gu) ?? []);
for (const q of ['請求書', 'текст', 'café', 'id', '請求', 'größeBerechnen']) {
  const m = terms(q).map((t) => `"${t}"`).join(' OR ');
  console.log(q, '| trigram', db.prepare('select count(*) n from t where t match ?').get(m).n, '| unicode61', db.prepare('select count(*) n from u where u match ?').get(m).n);
}
// prerelease comparison
const cmp = (a, b) => { const A = a.split('.'), B = b.split('.'); for (let i = 0; i < Math.max(A.length, B.length); i++) { if (A[i] === undefined) return -1; if (B[i] === undefined) return 1; if (A[i] === B[i]) continue; const n = /^\d+$/.test(A[i]), m = /^\d+$/.test(B[i]); if (n && m) return Number(A[i]) - Number(B[i]) < 0 ? -1 : 1; if (n !== m) return n ? -1 : 1; return A[i] < B[i] ? -1 : 1; } return 0; };
console.log('prerelease', cmp('beta.2', 'beta.10'), cmp('beta.10', 'beta.2'), cmp('beta', 'beta.1'), cmp('1', 'alpha'), cmp('rc.1', 'beta.9'), cmp('beta.2', 'beta.2'));
// order stability and window size
const repo = mkdtempSync(join(process.env.TMPDIR, 's8-')); mkdirSync(join(repo, 'src'));
for (let i = 0; i < 60; i++) writeFileSync(join(repo, `src/f${i}.ts`), `export function invoiceStep${i}(){ return 1 }\n`);
for (let i = 0; i < 3; i++) writeFileSync(join(repo, `src/t${i}.ts`), `/** ${'filler words about the ledger. '.repeat(20)} */\nexport interface LedgerRow${i} { invoice: string }\n`);
const mast = (...a) => { try { return execFileSync(process.execPath, [H + '/build/dist/cli/index.js', ...a], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] }).toString(); } catch (e) { return `EXIT ${e.status} ${e.stdout}${e.stderr}`; } };
mast('index', '.');
const list = (...a) => JSON.parse(mast('search', 'invoice', ...a, '--json')).results.map((r) => r.symbol_name).join(',');
const seen = new Set(); for (let i = 0; i < 5; i++) seen.add(list('-n', '50')); console.log('distinct orders in 5 runs:', seen.size);
for (const n of ['5', '10', '14', '15', '16', '20']) console.log('interface hits with -n', n, ':', list('-t', 'interface', '-n', n) || 'NONE');
for (const n of ['0', '-1', 'abc', '51', '1.5', '']) console.log('limit', JSON.stringify(n), mast('search', 'invoice', '-n', n).split('\n')[0].slice(0, 110));
for (const [f, v] of [['-t', 'klass'], ['-l', 'python']]) console.log(f, v, mast('search', 'invoice', f, v).split('\n')[0].slice(0, 130));
