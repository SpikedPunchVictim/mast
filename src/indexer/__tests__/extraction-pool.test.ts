import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractFile } from '../../ast/extract.js';
import { openDatabase, sql } from '../../graph/db.js';
import { resolveConfig } from '../../store/config.js';
import { areWorthThreads, ExtractionPool, MIN_BYTES_FOR_THREADS, MIN_FILES_FOR_THREADS, type ExtractJob, type ParallelExtractor } from '../extraction-pool.js';
import { runIndex } from '../index.js';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FILES = MIN_FILES_FOR_THREADS + 24;

/** A thread cannot load the sources Vitest compiles in memory, so they are compiled to `outDir`. */
function compileSources(outDir: string): URL {
  const src = join(PACKAGE_ROOT, 'src');
  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (!entry.isFile() || !path.endsWith('.ts') || path.includes('__tests__')) continue;
    const target = join(outDir, relative(src, path)).replace(/\.ts$/, '.js');
    mkdirSync(dirname(target), { recursive: true });
    const { outputText } = ts.transpileModule(readFileSync(path, 'utf-8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    writeFileSync(target, outputText);
  }
  writeFileSync(join(outDir, 'package.json'), '{"type":"module"}');
  symlinkSync(join(PACKAGE_ROOT, 'node_modules'), join(outDir, 'node_modules'));
  return pathToFileURL(join(outDir, 'indexer', 'extract-worker.js'));
}

let compiled: string;
let workerUrl: URL;
let root: string;
const pools: ExtractionPool[] = [];

function pool(options: { url?: URL; threads?: number; idleMs?: number } = {}): ExtractionPool {
  const made = new ExtractionPool({ workerUrl: options.url ?? workerUrl, maxThreads: options.threads ?? 3, idleMs: options.idleMs ?? 60_000 });
  pools.push(made);
  return made;
}

const job = (name: string): ExtractJob => ({ path: join(root, name), projectRoot: root, contextLines: 3, chunkSplitThreshold: 100, markdownHeadingDepth: 2, settingsKey: 'same' });

/** Each file calls into the next one, so every file has an edge another file's rows decide. */
function writeProject(body: string): void {
  for (let i = 0; i < FILES; i++) {
    writeFileSync(join(root, `f${i}.ts`), `import { run${(i + 1) % FILES} } from './f${(i + 1) % FILES}.js';\nexport function run${i}(): void { run${(i + 1) % FILES}(); ${body} }\n`);
  }
}

async function graph(stateDir: string): Promise<string[]> {
  const db = openDatabase(stateDir);
  const rows = await sql<{ line: string }>`
    SELECT s.name || ' ' || e.edge_type || ' ' || t.name AS line
    FROM edges e JOIN symbols s ON s.id = e.from_id JOIN symbols t ON t.id = e.to_id
    UNION ALL SELECT chunk_id || content FROM chunks`.execute(db);
  await db.destroy();
  return rows.rows.map((row) => row.line).sort();
}

const config = (name: string) => resolveConfig({ projectRoot: root, stateDirOverride: join(root, name) });

beforeAll(() => {
  compiled = realpathSync(mkdtempSync(join(tmpdir(), 'mast-pool-build-')));
  workerUrl = compileSources(compiled);
});
afterAll(() => rmSync(compiled, { recursive: true, force: true }));
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'mast-pool-')));
});
afterEach(async () => {
  await Promise.all(pools.splice(0).map((made) => made.close()));
  rmSync(root, { recursive: true, force: true });
});

describe('ExtractionPool', () => {
  it('returns what extracting on this thread returns', async () => {
    writeProject('');
    const names = Array.from({ length: FILES }, (_, i) => `f${i}.ts`);
    const made = pool();

    const outcomes = await Promise.all(names.map((name) => made.extract(job(name))));

    expect(outcomes.map((outcome) => (outcome.ok ? outcome.result : outcome.error)))
      .toEqual(names.map((name) => extractFile(join(root, name), root, 3, 100, 2)));
  });

  it('never runs more threads than it is allowed', async () => {
    writeProject('');
    const made = pool({ threads: 2 });

    const work = Array.from({ length: FILES }, (_, i) => made.extract(job(`f${i}.ts`)));

    expect(made.threads).toBe(2);
    await Promise.all(work);
  });

  it('reports a file that cannot be read, and goes on to the next', async () => {
    writeProject('');
    const made = pool({ threads: 1 });

    const [missing, present] = await Promise.all([made.extract(job('gone.ts')), made.extract(job('f0.ts'))]);

    expect([missing?.ok, present?.ok]).toEqual([false, true]);
  });

  it('extracts here what a thread that died was holding', async () => {
    writeProject('');
    const dies = join(compiled, 'dies.js');
    writeFileSync(dies, `import { parentPort } from 'node:worker_threads'; parentPort.on('message', () => { throw new Error('died'); });`);
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const made = pool({ url: pathToFileURL(dies), threads: 1 });

    const outcomes = await Promise.all([made.extract(job('f0.ts')), made.extract(job('f1.ts'))]);

    expect(outcomes.map((outcome) => outcome.ok && outcome.result.symbols.length)).toEqual([1, 1]);
  });

  it('stops its threads once it has had nothing to do for a while', async () => {
    writeProject('');
    const made = pool({ idleMs: 20 });

    await made.extract(job('f0.ts'));

    await vi.waitFor(() => expect(made.threads).toBe(0));
  });
});

describe('sharedExtractionPool', () => {
  // From the sources there is no file a thread could load, and the answer is
  // null. A renamed entry point would make the built package answer null too,
  // and nothing else would notice: every result would still be right.
  it.skipIf(availableParallelism() < 3)('has threads in the built package', async () => {
    const built: typeof import('../extraction-pool.js') = await import(new URL('./extraction-pool.js', workerUrl).href);

    expect(built.sharedExtractionPool()).toBeInstanceOf(built.ExtractionPool);
  });
});

describe('runIndex with threads', () => {
  /** Counts what is sent to threads. */
  const counting = (inner: ParallelExtractor): ParallelExtractor & { asked: string[] } => {
    const asked: string[] = [];
    return { asked, extract: (file) => { asked.push(file.path); return inner.extract(file); } };
  };

  it('stores the same graph as one thread, in a full index and in a catch-up', async () => {
    writeProject('');
    const extractor = counting(pool());
    await runIndex(config('one'), { incremental: false, parallelExtractor: null });
    await runIndex(config('many'), { incremental: false, parallelExtractor: extractor });
    const full = [await graph(join(root, 'one')), await graph(join(root, 'many'))];

    writeProject('void 0;\n');
    await runIndex(config('one'), { incremental: true, parallelExtractor: null });
    await runIndex(config('many'), { incremental: true, parallelExtractor: extractor });
    const caughtUp = [await graph(join(root, 'one')), await graph(join(root, 'many'))];

    expect(extractor.asked).toHaveLength(2 * FILES);
    expect(full[1]).toEqual(full[0]);
    expect(caughtUp[1]).toEqual(caughtUp[0]);
    expect(caughtUp[0]).not.toEqual(full[0]);
  });

  it('extracts unchanged files in threads when they have to be resolved again', async () => {
    writeProject('');
    writeFileSync(join(root, 'hub.ts'), 'export function hub(): void {}\n');
    for (let i = 0; i < FILES; i++) writeFileSync(join(root, `f${i}.ts`), `import { hub } from './hub.js';\nexport function run${i}(): void { hub(); }\n`);
    await runIndex(config('many'), { incremental: false, parallelExtractor: null });
    writeFileSync(join(root, 'hub.ts'), 'export function hub(): number { return 1; }\n');
    const extractor = counting(pool());

    await runIndex(config('many'), { incremental: true, parallelExtractor: extractor });
    await runIndex(config('one'), { incremental: false, parallelExtractor: null });

    expect(extractor.asked).toHaveLength(FILES);
    expect(await graph(join(root, 'many'))).toEqual(await graph(join(root, 'one')));
  });

  it('starts no thread for a few files', async () => {
    writeFileSync(join(root, 'a.ts'), 'export const a = 1;\n');
    const extractor = counting(pool());

    await runIndex(config('many'), { incremental: false, parallelExtractor: extractor });

    expect(extractor.asked).toEqual([]);
  });

  it('counts a file a thread could not extract as a parse error, and retries it next time', async () => {
    writeProject('');
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const inner = pool();
    const failing: ParallelExtractor = {
      extract: (file) => (file.path.endsWith('f3.ts') ? Promise.resolve({ ok: false, error: 'no' }) : inner.extract(file)),
    };

    const first = await runIndex(config('many'), { incremental: false, parallelExtractor: failing });
    const second = await runIndex(config('many'), { incremental: true, parallelExtractor: null });

    expect([first.parseErrors, second.filesIndexed]).toEqual([1, 1]);
  });

  it('reports a mis-cased import a thread saw', async () => {
    writeProject('');
    const inner = pool();
    const seen = { fromFile: 'f0.ts', specifier: './F1.js', onDiskPath: 'f1.ts' };
    // Whether a wrong case resolves at all depends on the filesystem, so the report is supplied.
    const reporting: ParallelExtractor = {
      extract: async (file) => {
        const outcome = await inner.extract(file);
        return outcome.ok && file.path.endsWith('f0.ts') ? { ...outcome, miscased: { count: 1, samples: [seen] } } : outcome;
      },
    };

    const result = await runIndex(config('many'), { incremental: false, parallelExtractor: reporting });

    expect(result.miscasedImports).toEqual({ count: 1, samples: [seen] });
  });
});

describe('whether files are worth starting threads for', () => {
  it.each([
    ['one edited file', [30_000], false],
    ['a few ordinary files', Array.from({ length: MIN_FILES_FOR_THREADS - 1 }, () => 10_000), false],
    ['many small files', Array.from({ length: MIN_FILES_FOR_THREADS }, () => 100), true],
    ['one very large file', [MIN_BYTES_FOR_THREADS], true],
    ['a few files that are large together', [100_000, 100_000, 50_000], true],
  ])('%s', (_, sizes, expected) => {
    expect(areWorthThreads(sizes)).toBe(expected);
  });
});

it('has a thread read the import settings again once they are said to have changed', async () => {
  const lead = (dir: string): void => { writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@app/*': [`./${dir}/*`] } } })); };
  for (const dir of ['old', 'new']) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, 'm.ts'), 'export const m = 1;\n');
  }
  writeFileSync(join(root, 'use.ts'), "import { m } from '@app/m';\nexport const n = m;\n");
  const one = pool({ threads: 1 });
  const leadsTo = async (settingsKey: string): Promise<string> => JSON.stringify(await one.extract({ ...job('use.ts'), settingsKey }));

  lead('old');
  expect(await leadsTo('before')).toContain('old/m.ts');
  lead('new');
  expect(await leadsTo('after')).toContain('new/m.ts');
});
