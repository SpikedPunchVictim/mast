// run: H=<folder> node <script>, see README.md; sets TMPDIR, BUILD, HOME for itself
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
export const ROOT = process.env.H;
process.env.TMPDIR = join(ROOT, 'tmp'); process.env.NO_COLOR = '1'; process.env.BUILD = join(ROOT, 'build');
process.env.HOME = join(ROOT, 'tmp', 'home'); mkdirSync(process.env.HOME, { recursive: true });
const l = await import(`${process.env.H}/repo/docs/defects/repro/2026-12-25-bug-hunt/lib.mjs`);
export const { put, project, mast, git, withServer, pause } = l;
export const B = process.env.BUILD;
export const show = (label, v) => console.log(`--- ${label}\n` + (typeof v === 'string' ? v : JSON.stringify(v, null, 1)).slice(0, 1800));
export const strip = (r) => { const b = r.body && { ...r.body }; if (b) delete b._stats; return { failed: r.failed || undefined, body: b ?? r.text, notes: r.notes }; };
