import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// ---------------------------------------------------------------------------
// D310. A scorecard names every file by its path relative to `--root`, and
// falls back to the absolute path for a file outside it. A module reached
// through a symlinked `node_modules` entry — a workspace package under pnpm —
// comes back from the compiler as its real path. When `--root` is itself a
// spelling of that path rather than the real one (`/tmp` for `/private/tmp` on
// macOS), every such file is "outside" the root: the names, the keys and
// `program_files_hash` change, and `compare` refuses two runs of one tree.
// The corpus is untouched; only the spelling of `--root` differs.
// ---------------------------------------------------------------------------

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const SCORECARD = join(REPO, 'eval-suite', 'graph-scorecard.mjs');
const CLI = join(REPO, 'dist', 'cli', 'index.js');

// `dep` is reached only through the `node_modules` link, as a workspace package is.
const project = `import { Dep } from 'dep';
export class Tool { run(d: Dep): void { d.go(); } }
export function use(t: Tool, d: Dep): void { t.run(d); }
`;
const dep = `export class Dep { go(): void {} }
`;

describe('a scorecard over the same corpus, reached by two spellings of its root', () => {
  let base;
  let corpus;
  let link;
  let state;

  beforeAll(() => {
    // `tmpdir()` may be a spelling of the real path (`/var` is a link to
    // `/private/var` on macOS). The first score is given the real spelling,
    // the second one reached through that link.
    const logical = mkdtempSync(join(tmpdir(), 'mast-scorecard-root-'));
    base = realpathSync(logical);
    // The two roots end in the same name, as `/tmp/x` and `/private/tmp/x` do:
    // `compare` refuses cards whose `root` differs, which is a different check.
    corpus = join(base, 'a', 'corpus');
    link = join(logical, 'b');
    state = join(base, 'state');
    mkdirSync(join(corpus, 'src'), { recursive: true });
    mkdirSync(join(corpus, 'dep'), { recursive: true });
    mkdirSync(join(corpus, 'node_modules'), { recursive: true });
    writeFileSync(join(corpus, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ['src/**/*.ts'] }));
    writeFileSync(join(corpus, 'src', 'tool.ts'), project);
    writeFileSync(join(corpus, 'dep', 'index.ts'), dep);
    writeFileSync(join(corpus, 'dep', 'package.json'), JSON.stringify({ name: 'dep', types: 'index.ts' }));
    symlinkSync(join('..', 'dep'), join(corpus, 'node_modules', 'dep'));
    symlinkSync(join(base, 'a'), link);
    execFileSync('node', [CLI, 'index'], { cwd: corpus, env: { ...process.env, MAST_STATE_DIR: state }, stdio: 'pipe' });
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const score = (root, out) => {
    execFileSync(
      'node',
      [SCORECARD, 'run', '--root', root, '--tsconfig', 'tsconfig.json', '--db', join(state, 'graph.db'), '--out', out],
      { stdio: 'pipe' },
    );
    return JSON.parse(readFileSync(out, 'utf8'));
  };

  it('names the same files, so the two cards compare', () => {
    const direct = score(corpus, join(base, 'direct.json'));
    const throughTheLink = score(join(link, 'corpus'), join(base, 'link.json'));

    expect(throughTheLink.meta.program_files_hash).toBe(direct.meta.program_files_hash);
    expect(throughTheLink.meta.corpus_hash).toBe(direct.meta.corpus_hash);
    expect(throughTheLink.items).toEqual(direct.items);
    expect(() =>
      execFileSync('node', [SCORECARD, 'compare', join(base, 'direct.json'), join(base, 'link.json')], { stdio: 'pipe' }),
    ).not.toThrow();
  });
});
