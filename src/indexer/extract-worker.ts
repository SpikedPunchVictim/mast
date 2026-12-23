// Side effect on import: listens for jobs. The entry point of the threads
// `ExtractionPool` starts, and not to be imported by anything else.
import { parentPort } from 'node:worker_threads';
import { extractFile } from '../ast/extract.js';
import type { ExtractJob, WorkerReply } from './extraction-pool.js';
import { getImportResolver } from './import-resolver.js';

function run(job: ExtractJob): WorkerReply['outcome'] {
  try {
    const result = extractFile(job.path, job.projectRoot, job.contextLines, job.chunkSplitThreshold, job.markdownHeadingDepth);
    // This thread has a resolver of its own, so what it noticed is sent along.
    return { ok: true, result, miscased: getImportResolver(job.projectRoot).drainMiscased() };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

parentPort?.on('message', ({ id, job }: { readonly id: number; readonly job: ExtractJob }) => {
  const reply: WorkerReply = { id, outcome: run(job) };
  parentPort?.postMessage(reply);
});
