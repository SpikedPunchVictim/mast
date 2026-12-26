import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveConfig, writeStateConfig, type ResolveConfigOptions } from '../config.js';
import { UserError } from '../../user-error.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'mast-saved-settings-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const PROJECT = 'mast.config.json';
const SAVED = '.mast/config.json';
const write = (file: string, text: string): void => {
  mkdirSync(join(root, '.mast'), { recursive: true });
  writeFileSync(join(root, file), text);
};
/** What `mast init` and `mast serve` do as they start. */
const start = (options: ResolveConfigOptions = {}): ReturnType<typeof resolveConfig> => {
  const config = resolveConfig({ projectRoot: root, ...options });
  writeStateConfig(config.resolved_state_dir, config);
  return config;
};

describe('a setting taken out of mast.config.json (D375)', () => {
  const byDefault = (): ReturnType<typeof resolveConfig> => resolveConfig({ projectRoot: join(root, 'nothing-here') });

  it.each([
    ['exclude_patterns', ['gen/**']],
    ['file_extensions', ['.ts']],
    ['include_dot_dirs', ['.agents']],
    ['respect_gitignore', true],
    ['context_lines', 9],
  ] as const)('%s goes back to its default', (key, value) => {
    write(PROJECT, JSON.stringify({ [key]: value }));
    expect(start()[key]).toEqual(value);

    rmSync(join(root, PROJECT));

    expect(start()[key]).toEqual(byDefault()[key]);
  });

  it('keeps what `mast init` was told, over any number of starts', () => {
    start({ extensions: ['.py'], excludePatterns: ['gen/**'] });
    start();

    expect(start()).toMatchObject({ file_extensions: ['.py'], exclude_patterns: ['gen/**'] });
  });

  it('keeps an edit of the saved file', () => {
    write(SAVED, JSON.stringify({ context_lines: 7 }));
    start();

    expect(start().context_lines).toBe(7);
  });

  it('does not save a default, so that a later mast can change it', () => {
    start();

    expect(Object.keys(JSON.parse(readFileSync(join(root, SAVED), 'utf8')) as object)).not.toContain('exclude_patterns');
  });
});

describe('settings that cannot work (D384)', () => {
  it.each([
    ['chunk_split_threshold', 0],
    ['chunk_split_threshold', -5],
    ['file_extensions', '.ts'],
    ['file_extensions', ['*.ts']],
    ['file_extensions', ['']],
    ['exclude_patterns', 'gen/**'],
    ['context_lines', 'three'],
    ['respect_gitignore', 'yes'],
  ])('refuses %s: %j in either file, and names the file and the key', (key, value) => {
    for (const file of [PROJECT, SAVED]) {
      write(file, JSON.stringify({ [key]: value }));
      expect(() => resolveConfig({ projectRoot: root })).toThrow(UserError);
      expect(() => resolveConfig({ projectRoot: root })).toThrow(new RegExp(`${file.replace(/\./g, '\\.')}: ${key} must be`));
      rmSync(join(root, file));
    }
  });

  it('refuses a pattern given to --extensions', () => {
    expect(() => resolveConfig({ projectRoot: root, extensions: ['*.ts'] })).toThrow(/--extensions must be/);
  });

  it.each([[['ts']], [['.ts']]])('reads the extensions %j as [".ts"], from both files', (value) => {
    write(PROJECT, JSON.stringify({ file_extensions: value }));
    expect(resolveConfig({ projectRoot: root }).file_extensions).toEqual(['.ts']);
    rmSync(join(root, PROJECT));

    write(SAVED, JSON.stringify({ file_extensions: value }));
    expect(resolveConfig({ projectRoot: root }).file_extensions).toEqual(['.ts']);
  });

  it('names a saved file that is cut short, and says what to do (D382)', () => {
    write(SAVED, '{"exclude_patterns": ["gen');

    expect(() => resolveConfig({ projectRoot: root })).toThrow(UserError);
    expect(() => resolveConfig({ projectRoot: root })).toThrow(/\.mast\/config\.json is not valid JSON.*Delete it/s);
  });
});
