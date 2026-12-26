import { afterEach, beforeEach, describe, it } from 'vitest';
import { rmSync } from 'node:fs';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// D360: a default export without a name was not indexed, so nothing linked to it.
describe('a default export without a name', () => {
  let root: string;
  beforeEach(() => { root = makeProject('mast-unnamed-default-'); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it.each([
    ['function', 'export default function () {}\n', 'run();', 'handler'],
    ['arrow', 'export default () => 1;\n', 'run();', 'handler'],
    ['class', 'export default class { constructor() {} }\n', 'new run();', 'handler.constructor'],
  ])('has the callers that import it: %s', async (_, declared, use, target) => {
    writeFiles(root, { 'handler.ts': declared, 'use.ts': `import run from './handler';\nexport function go() { ${use} }\n` });

    await expectEdges(root, [`POTENTIAL_CALL use.ts:go -> handler.ts:${target}`]);
  });
});
