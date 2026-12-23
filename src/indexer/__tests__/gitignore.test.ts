import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../../store/config.js';
import { walkProject } from '../walker.js';
import { makeProject, writeFiles } from './graph-fixture.js';

const SOURCE = 'export const x = 1;\n';

describe('respect_gitignore (D068)', () => {
  let root: string;

  beforeEach(() => {
    root = makeProject('gitignore');
    writeFiles(root, {
      '.gitignore': 'generated/\n*.gen.ts\n',
      'src/a.ts': SOURCE,
      'src/api.gen.ts': SOURCE,
      'generated/client.ts': SOURCE,
      'generated/kept.ts': SOURCE,
      'packages/one/.gitignore': '/local.ts\n',
      'packages/one/local.ts': SOURCE,
      'packages/one/index.ts': SOURCE,
      'packages/one/new.ts': SOURCE,
    });
    git('init', '-q');
    git('add', '.gitignore', 'src/a.ts', 'packages/one/index.ts');
    git('add', '-f', 'generated/kept.ts');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function git(...args: readonly string[]): void {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  }

  async function walked(config: Record<string, unknown>, projectRoot = root): Promise<readonly string[]> {
    writeFileSync(join(projectRoot, 'mast.config.json'), JSON.stringify(config));
    return (await walkProject(resolveConfig({ projectRoot }))).map((entry) => entry.relativePath);
  }

  it('is off by default: ignored files are indexed', async () => {
    expect(await walked({})).toEqual(expect.arrayContaining(['generated/client.ts', 'src/api.gen.ts', 'packages/one/local.ts']));
  });

  it('leaves out what git ignores, and keeps new files and ignored ones that are tracked', async () => {
    expect(await walked({ respect_gitignore: true })).toEqual([
      'generated/kept.ts',
      'packages/one/index.ts',
      'packages/one/new.ts',
      'src/a.ts',
    ]);
  });

  it('applies the rules above a project that is a directory of the repository', async () => {
    writeFiles(root, { 'packages/one/api.gen.ts': SOURCE });

    expect(await walked({ respect_gitignore: true }, join(root, 'packages/one'))).toEqual(['index.ts', 'new.ts']);
  });

  it('asks about this repository when a git hook has named another in the environment', async () => {
    vi.stubEnv('GIT_DIR', join(root, 'nowhere'));

    expect(await walked({ respect_gitignore: true })).not.toContain('src/api.gen.ts');
  });

  it('changes nothing in a directory that is in no repository', async () => {
    rmSync(join(root, '.git'), { recursive: true });

    expect(await walked({ respect_gitignore: true })).toContain('src/api.gen.ts');
  });

  it('fails rather than index ignored files when git cannot be run', async () => {
    vi.stubEnv('PATH', '/nonexistent');

    await expect(walked({ respect_gitignore: true })).rejects.toThrow('respect_gitignore');
  });

  it('is refused when it is not true or false', async () => {
    await expect(walked({ respect_gitignore: 'yes' })).rejects.toThrow('respect_gitignore');
  });
});
