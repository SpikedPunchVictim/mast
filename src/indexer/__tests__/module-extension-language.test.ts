// D181's residual. `.mjs` and `.cjs` are not in `DEFAULT_FILE_EXTENSIONS`, so a
// project indexes them only when it names them (`file_extensions`, or
// `mast init --extensions`). When it did, no extractor was registered for either
// extension: every such file threw "No extractor registered for extension" and
// was counted as a parse error, so mast reported a project's ESM sources as
// unparseable rather than as absent. The row's own note said `languageFromExt`
// calls them TypeScript, which is the second half — that function is never
// reached while the extension has no extractor.

import { rmSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { languageFromExt } from '../../ast/extractors/typescript.js';
import { resolveConfig } from '../../store/config.js';
import { runIndex } from '../index.js';
import { dumpGraph, makeProject, writeFiles } from './graph-fixture.js';

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('the language of a module file (D181)', () => {
  it.each([
    ['.js', 'javascript'],
    ['.jsx', 'javascript'],
    ['.mjs', 'javascript'],
    ['.cjs', 'javascript'],
    ['.ts', 'typescript'],
    ['.mts', 'typescript'],
    ['.cts', 'typescript'],
  ] as const)('reads %s as %s', (extension, language) => {
    expect(languageFromExt(extension)).toBe(language);
  });
});

describe('a project that names .mjs among its extensions (D181)', () => {
  const FILES = {
    'src/tool.ts': 'export class Tool { run(): void {} }\nexport class Other { run(): void {} }\n',
    'src/base.ts': "import { Tool } from './tool.js';\nexport class TypedBase { a: Tool = new Tool(); run(): void {} }\n",
    'src/k.mjs': [
      "import { Tool, Other } from './tool.js';",
      "import { TypedBase } from './base.js';",
      'class J2 { a = new Tool(); }',
      'class J3 extends J2 { constructor() { super(); this.a = new Other(); } m() { this.a.run(); } }',
      'class J4 extends TypedBase { constructor() { super(); this.a = new Other(); this.run = () => {}; } }',
      'export function own() { new J2().a.run(); }',
      'export function inherited() { new J3().a.run(); }',
      'export function overTyped() { new J4().a.run(); }',
      'export function method() { new J4().run(); }',
      '',
    ].join('\n'),
  };

  async function indexMjs(): Promise<ReturnType<typeof resolveConfig>> {
    dir = makeProject('module-extension-language');
    writeFiles(dir, FILES);
    const config = resolveConfig({ projectRoot: dir, extensions: ['.ts', '.mjs'] });
    await runIndex(config, { incremental: false });
    return config;
  }

  it('indexes the file instead of counting it as a parse error', async () => {
    const config = await indexMjs();

    const dump = await dumpGraph(config, { withResolution: false });
    expect(dump.edges.length).toBeGreaterThan(0);
    expect(existsSync(config.resolved_state_dir)).toBe(true);
  });

  it('reads its call edges by the same rule a .js file gets', async () => {
    const config = await indexMjs();

    const dump = await dumpGraph(config, { withResolution: false, edgeTypes: ['POTENTIAL_CALL'] });
    expect(dump.edges).toEqual([
      'POTENTIAL_CALL src/base.ts:TypedBase -> src/tool.ts:Tool',
      'POTENTIAL_CALL src/k.mjs:J2 -> src/tool.ts:Tool',
      'POTENTIAL_CALL src/k.mjs:J3.constructor -> src/tool.ts:Other',
      'POTENTIAL_CALL src/k.mjs:J4.constructor -> src/tool.ts:Other',
      'POTENTIAL_CALL src/k.mjs:inherited -> src/k.mjs:J3.constructor',
      'POTENTIAL_CALL src/k.mjs:method -> src/k.mjs:J4.constructor',
      'POTENTIAL_CALL src/k.mjs:overTyped -> src/k.mjs:J4.constructor',
      'POTENTIAL_CALL src/k.mjs:own -> src/k.mjs:J2',
    ].sort());
  });
});
