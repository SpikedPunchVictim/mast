import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { programOptions } from '../program-options.mjs';

const ts = createRequire(import.meta.url)('typescript');

// D203: the scorecard's program held 1451 files from one directory and 1337 from another,
// over one corpus. With no `configFilePath` the compiler looks for `@types` upward from the
// current directory of the process, not from the tsconfig, so which declarations the
// reference was built from depended on where `run` was started.
describe('programOptions', () => {
  let corpus;
  let elsewhere;
  const write = (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const filesOfProgramRunFrom = (cwd) => {
    const configPath = join(corpus, 'tsconfig.json');
    const read = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, corpus);
    const options = programOptions(parsed.options, configPath);
    const host = ts.createCompilerHost(options);
    host.getCurrentDirectory = () => cwd;
    return ts.createProgram({ rootNames: parsed.fileNames, options, host }).getSourceFiles().map((f) => f.fileName);
  };

  beforeEach(() => {
    const base = mkdtempSync(join(tmpdir(), 'mast-program-options-'));
    corpus = join(base, 'corpus');
    elsewhere = join(base, 'elsewhere');
    write(join(corpus, 'tsconfig.json'), '{"compilerOptions":{"target":"es2020","noLib":true}}');
    write(join(corpus, 'a.ts'), 'export const a = 1;');
    write(join(elsewhere, 'node_modules/@types/stray/index.d.ts'), 'declare const stray: number;');
  });
  afterEach(() => {
    rmSync(join(corpus, '..'), { recursive: true, force: true });
  });

  it('builds the same program whatever directory the process runs in', () => {
    const fromCorpus = filesOfProgramRunFrom(corpus);
    const fromElsewhere = filesOfProgramRunFrom(elsewhere);

    expect(fromElsewhere).toEqual(fromCorpus);
  });

  it('takes @types from beside the tsconfig', () => {
    write(join(corpus, 'node_modules/@types/near/index.d.ts'), 'declare const near: number;');

    expect(filesOfProgramRunFrom(elsewhere).some((f) => f.includes('/@types/near/'))).toBe(true);
  });

  it('does not emit', () => {
    expect(programOptions({}, join(corpus, 'tsconfig.json')).noEmit).toBe(true);
  });
});
