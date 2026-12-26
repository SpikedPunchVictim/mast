import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractFile, extractFileSignatures } from '../../extract.js';

// ---------------------------------------------------------------------------
// D360 — a default export with no name of its own is indexed under the file's
// name. D361 — each name of one `const` statement is indexed.
// ---------------------------------------------------------------------------

describe('a file with an unnamed default export', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mast-default-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const extract = (name: string, code: string): ReturnType<typeof extractFile> => {
    writeFileSync(join(dir, name), code);
    return extractFile(join(dir, name), dir, 0, 100);
  };
  const defaultsOf = (name: string, code: string): string[] =>
    extract(name, code).symbols.filter((s) => s.isDefaultExport === true).map((s) => `${s.kind} ${s.name}`);

  it.each([
    ['a function', 'export default function () { needle(); }', 'function handler'],
    ['a generator', 'export default function* () { needle(); }', 'function handler'],
    ['an arrow function', 'export default async () => needle();', 'function handler'],
    ['a function in brackets', 'export default (function () { needle(); });', 'function handler'],
    ['a class', 'export default class { run() { needle(); } }', 'class handler'],
  ])('gives %s a symbol named after the file', (_, code, symbol) => {
    expect(defaultsOf('handler.ts', code)).toEqual([symbol]);
  });

  it.each([
    ['a call', 'export default defineConfig({ needle: 1 });'],
    ['an object', 'export default { needle: 1 };'],
    ['an object under a cast', 'export default { needle: 1 } as Config;'],
    ['an object under export =', 'export = { needle: 1 };'],
  ])('keeps the text of %s under the name of the file, with no symbol', (_, code) => {
    const { chunks, symbols } = extract('handler.ts', code);

    expect(chunks.map((c) => [c.symbol_name, c.chunk_type, c.is_exported, c.content.includes('needle')])).toEqual([['handler', 'block', true, true]]);
    expect(symbols.filter((s) => s.name === 'handler')).toEqual([]);
  });

  it('gives the methods of an unnamed class symbols, and their calls the method as caller', () => {
    const { symbols, edges } = extract('handler.ts', `import { go } from './go.js';\nexport default class { run() { go(); } }\n`);

    expect(symbols.map((s) => s.name)).toContain('handler.run');
    expect(edges.filter((e) => e.edgeType === 'POTENTIAL_CALL').map((e) => `${e.fromName}->${e.toName}`)).toEqual(['handler.run->go']);
  });

  it('gives a call inside an unnamed function that function as caller', () => {
    const { edges } = extract('handler.ts', `import { go } from './go.js';\nexport default () => go();\n`);

    expect(edges.filter((e) => e.edgeType === 'POTENTIAL_CALL').map((e) => `${e.fromName}->${e.toName}`)).toEqual(['handler->go']);
  });

  it.each([
    ['a function the file declares', 'handler.ts', 'function handler() {}\nexport default () => handler();'],
    ['a name the file imports', 'handler.ts', `import { handler } from './b.js';\nexport default () => handler();`],
    ['a member of a class, having a dot in it', 'cat.service.ts', 'export default () => 1;'],
  ])('is called default where the name of the file would be taken for %s', (_, file, code) => {
    expect(defaultsOf(file, code)).toEqual(['function default']);
  });

  it('has a signature under the same name', () => {
    writeFileSync(join(dir, 'handler.ts'), 'export default (a: string): number => a.length;\n');

    expect(extractFileSignatures(join(dir, 'handler.ts')).map((s) => [s.name, s.returnType])).toEqual([['handler', 'number']]);
  });

  it.each([
    ['export const a = 1, b = 2;', ['a', 'b']],
    ['export const { a, b: c, ...rest } = x;', ['a', 'c', 'rest']],
    ['export const [d, , e = 1] = x;', ['d', 'e']],
    ['export const a = 1, { b } = x;', ['a', 'b']],
  ])('indexes every name of %s', (code, names) => {
    const { chunks } = extract('many.ts', code);

    expect(chunks.filter((c) => c.is_exported).map((c) => c.symbol_name)).toEqual(names);
    expect(new Set(chunks.map((c) => c.chunk_id)).size).toBe(chunks.length);
  });

  it('gives the second function of one const statement a symbol, and the calls in it', () => {
    const { symbols, edges } = extract('many.ts', `import { go } from './go.js';\nconst f = () => 1, g = () => go();\n`);

    expect(symbols.map((s) => s.name)).toEqual(['f', 'g']);
    expect(edges.filter((e) => e.edgeType === 'POTENTIAL_CALL').map((e) => `${e.fromName}->${e.toName}`)).toEqual(['g->go']);
  });

  it.each(['.js', '.jsx', '.tsx'])('reads JSX in a %s file (D362)', (extension) => {
    const { chunks } = extract(`view${extension}`, `import { go } from './go.js';\nexport function A() { return <div onClick={() => go()}>{'a'}</div>; }\nexport const B = () => <A />;\nexport function C() { go(); }\n`);

    expect(chunks.filter((c) => c.is_exported).map((c) => c.symbol_name)).toEqual(['A', 'B', 'C']);
  });
});
