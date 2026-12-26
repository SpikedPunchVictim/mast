// usage: damage.mjs <mast root>: which copies drop the lock, and what another process can then do to a database that is open here
import { createRequire } from 'node:module'; import { constants, copyFileSync, existsSync, mkdtempSync, statSync } from 'node:fs'; import { cp } from 'node:fs/promises'; import { execFileSync, spawnSync } from 'node:child_process'; import { join } from 'node:path'; import { tmpdir } from 'node:os';
const D = createRequire(join(process.argv[2], 'package.json'))('better-sqlite3'); const lib = createRequire(join(process.argv[2], 'package.json')).resolve('better-sqlite3');
const probe = `import fcntl,struct,sys
f=open(sys.argv[1],'rb+')
r=fcntl.fcntl(f,fcntl.F_GETLK,struct.pack('qqihh',0x40000000+2,510,0,fcntl.F_WRLCK,0))
print('free' if struct.unpack('qqihh',r)[3]==fcntl.F_UNLCK else 'held')`;
const lock = (f) => execFileSync('python3', ['-I', '-c', probe, f]).toString().trim();
const other = (f, body) => { const r = spawnSync(process.execPath, ['-e', `const D=require(${JSON.stringify(lib)});const d=new D(process.argv[1],{timeout:300});try{${body}}catch(e){process.stdout.write('error '+e.code)};d.close()`, f]); return r.stdout.toString() || r.stderr.toString().slice(0, 200); };
const ways = { none: () => {}, 'copyFileSync FICLONE (mast)': (f) => copyFileSync(f, f + '.c', constants.COPYFILE_FICLONE), 'copyFileSync plain': (f) => copyFileSync(f, f + '.c'), 'cp recursive (mast bootstrap)': (f) => cp(join(f, '..'), join(f, '..', '..', 'cp-' + process.pid + Math.random()), { recursive: true }) };
const acts = { 'write, close': `d.exec('insert into t values (2)')`, 'checkpoint(TRUNCATE), close': `process.stdout.write(JSON.stringify(d.pragma('wal_checkpoint(TRUNCATE)')))`, 'journal_mode=DELETE': `process.stdout.write(JSON.stringify(d.pragma('journal_mode=DELETE')))` };
for (const [way, go] of Object.entries(ways)) for (const [act, body] of Object.entries(acts)) {
  const f = join(mkdtempSync(join(tmpdir(), 'mast-locks-')), 'graph.db'); const a = new D(f); a.pragma('journal_mode = WAL'); a.exec('create table t (a); insert into t values (1)'); await go(f);
  const l = lock(f); const ino = statSync(f + '-wal').ino; const said = other(f, body); const same = existsSync(f + '-wal') && statSync(f + '-wal').ino === ino;
  let w; try { a.exec('insert into t values (3)'); w = 'ok'; } catch (e) { w = e.code; } const sees = other(f, `process.stdout.write(d.prepare('select group_concat(a) s from t').get().s)`);
  console.log(way.padEnd(30), 'lock', l, '|', act.padEnd(28), said.padEnd(44), '| same log', same, '| later write', w, '| others see', sees); a.close(); }
