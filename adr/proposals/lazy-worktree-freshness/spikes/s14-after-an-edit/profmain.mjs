// --import: SIGUSR2 starts and stops a CPU profile of the main thread, written to $PROF_DIR
import inspector from 'node:inspector'; import { writeFileSync } from 'node:fs'; import { isMainThread } from 'node:worker_threads';
if (isMainThread) { const s = new inspector.Session(); s.connect(); s.post('Profiler.enable'); let on = false, k = 0;
process.on('SIGUSR2', () => { if (!on) { s.post('Profiler.start'); on = true; } else { s.post('Profiler.stop', (e, r) => { if (!e) writeFileSync(`${process.env.PROF_DIR}/q${k++}.cpuprofile`, JSON.stringify(r.profile)); }); on = false; } }); }
