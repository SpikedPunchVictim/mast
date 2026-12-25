// Asks a running server questions while another process updates the same index.
// usage: ask-during-run.mjs <mast checkout> <build> <throwaway repo> <finished index> <scratch folder> <files to edit> <other run: yes|full|full-edits|no>
// full-edits: a full index run, and one more edit to a file about every 10 s while it works.
// The repo is edited and then restored with git, so give it a copy.
import { spawn, execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, constants, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
const [mast, build, repo, base, scratch, count, other] = process.argv.slice(2);
const { withServer, cliOf, git, pause } = await import(join(mast, 'eval-suite/workbench.mjs'));
const state = join(scratch, `state-${process.pid}`);
cpSync(base, state, { recursive: true, mode: constants.COPYFILE_FICLONE });
// Only files the index holds: an edit to one that mast leaves out, such as a test, gives a run nothing to do.
const indexed = new Set(Object.keys(JSON.parse(readFileSync(join(base, 'file_manifest.json'), 'utf8')).files ?? JSON.parse(readFileSync(join(base, 'file_manifest.json'), 'utf8'))).map((f) => (isAbsolute(f) ? relative(repo, f) : f)));
const files = git(repo, 'ls-files', 'packages/workflow/src', 'packages/cli/src', 'packages/core/src').split('\n').filter((f) => f.endsWith('.ts') && indexed.has(f)).slice(0, Number(count));
if (files.length !== Number(count)) throw new Error(`only ${files.length} of ${count} files to edit are in the index`);
try {
  await withServer({ build, repo, state }, async ({ ask }) => {
    const question = () => ask('mast_callers', { symbol: 'deepCopy' });
    for (let i = 0; i < 4; i++) await question();
    await pause(1500);
    // A new export changes what other files can see, so linking has work to do.
    for (const f of files) appendFileSync(join(repo, f), `\nexport function probe${process.pid}(): number { return 1; }\n`);
    const from = performance.now();
    let ended = other === 'no' ? 0 : null;
    let code = 0;
    const run = other === 'no' ? null : spawn(process.execPath, [cliOf(build), 'index', repo, ...(other.startsWith('full') ? [] : ['--incremental']), '--state-dir', state], { stdio: 'ignore' });
    run?.on('exit', (c) => { ended = performance.now() - from; code = c; });
    const asked = [];
    let edits = 0;
    while ((ended === null || performance.now() - from < 8000) && performance.now() - from < 120000) {
      if (other === 'full-edits' && ended === null && performance.now() - from > (edits + 1) * 10000) {
        edits += 1;
        appendFileSync(join(repo, files[0]), `\nexport function again${edits}(): number { return 1; }\n`);
      }
      const a = await question();
      asked.push({ ms: a.ms, warned: a.notes.length > 0 || a.body?.pending_edge_repairs !== undefined, failed: a.failed, callers: (a.body?.callers ?? a.body?.verified_callers ?? a.body?.results)?.length });
      await pause(100);
    }
    const ms = asked.map((a) => a.ms).sort((a, b) => a - b);
    console.log(`${build.split('/').at(-1).padEnd(13)} files ${String(files.length).padStart(3)} other ${other.padEnd(3)} run ${(ended / 1000).toFixed(1)} s exit ${code} | first ${asked[0].ms} ms  slowest ${ms.at(-1)}  median ${ms[ms.length >> 1]}  over 1 s: ${ms.filter((m) => m > 1000).length} of ${ms.length}  warned ${asked.filter((a) => a.warned).length}  failed ${asked.filter((a) => a.failed).length}  callers ${[...new Set(asked.map((a) => a.callers))].join('/')}`);
    console.log('  callers in answers without a warning:', asked.filter((a) => !a.warned).map((a) => a.callers).join());
    if (asked[0].callers === undefined) console.log('keys', Object.keys((await question()).body ?? {}).join());
  });
} finally {
  execFileSync('git', ['-C', repo, 'checkout', '--quiet', '--', '.']);
  rmSync(state, { recursive: true, force: true });
}
