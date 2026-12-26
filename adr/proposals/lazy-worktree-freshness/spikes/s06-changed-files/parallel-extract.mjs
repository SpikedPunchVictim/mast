// Usage: <mast> <repo> <file with one relative path per line> <workers,…>. Extracts every file on this thread, then
// again in worker threads, and compares the results. Worker times include starting the threads.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync, existsSync } from 'node:fs'; import { join } from 'node:path'; import { isDeepStrictEqual } from 'node:util'; import { fileURLToPath } from 'node:url';
const load = async (m) => (await import(join(m, 'dist/ast/extract.js'))).extractFile;
if (!isMainThread) {
  const { m, repo } = workerData; const extract = await load(m);
  parentPort.on('message', (batch) => { parentPort.postMessage(batch.map((p) => { try { return [p, extract(join(repo, p), repo, 3, 100, 2)]; } catch (e) { return [p, String(e)]; } })); });
  parentPort.postMessage('ready');
} else {
  const [m, repo, list, ns] = process.argv.slice(2); const files = readFileSync(list, 'utf8').split('\n').filter((p) => p && existsSync(join(repo, p)) && /\.(ts|tsx|js|jsx|mjs|cjs|md)$/.test(p));
  const extract = await load(m); const t = performance.now(); const one = new Map(files.map((p) => { try { return [p, extract(join(repo, p), repo, 3, 100, 2)]; } catch (e) { return [p, String(e)]; } }));
  console.log(`${files.length} files on this thread: ${(performance.now() - t).toFixed(0)} ms`);
  for (const n of ns.split(',').map(Number)) {
    const a = performance.now(); let next = 0, got = new Map(), ready = 0; const SIZE = 4; const cpu = process.cpuUsage(), elu = performance.eventLoopUtilization();
    await new Promise((done, fail) => { for (let i = 0; i < n; i++) { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { m, repo } }); w.on('error', fail); w.on('message', (r) => { if (r === 'ready') ready = performance.now() - a; else for (const [p, x] of r) got.set(p, x); if (next < files.length) { w.postMessage(files.slice(next, next + SIZE)); next += SIZE; } else w.terminate().then(() => { if (got.size === files.length) done(); }); }); } });
    const ms = performance.now() - a; const busy = performance.eventLoopUtilization(elu).active; const c = process.cpuUsage(cpu); const differ = files.filter((p) => !isDeepStrictEqual(one.get(p), got.get(p)));
    console.log(`${n} workers: ${ms.toFixed(0)} ms, last thread ready at ${ready.toFixed(0)} ms, this thread busy ${busy.toFixed(0)} ms, cpu ${((c.user + c.system) / 1e6).toFixed(1)} s, rss ${(process.memoryUsage().rss / 2 ** 20).toFixed(0)} MB, results that differ: ${differ.length} ${differ.slice(0, 3)}`);
  }
}
