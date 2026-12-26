import { describe, expect, it } from 'vitest';
import { listExports } from '../export-list.js';
import { parseSource } from '../parser.js';

const listOf = (source: string) => listExports(parseSource(source, '.ts'));
const named = (source: string): string[] => listOf(source).listed.map((e) => (e.from === undefined ? e.name : `${e.name} < ${e.from}`));

describe('listExports (D361)', () => {
  it.each([
    ["export { u as v, w } from './a';", ['v < ./a', 'w < ./a']],
    ["export { default } from './a';", ['default < ./a']],
    ["export { default as Box } from './a';", ['Box < ./a']],
    ["export * as all from './a';", ['all < ./a']],
    ["export { u as 'a-b' } from './a';", ['a-b < ./a']],
    ["import { a as b } from './a'; export { b };", ['b < ./a']],
    ["import d, * as ns from './a'; export { d, ns as n };", ['d < ./a', 'n < ./a']],
    ["import app from './app'; export default app;", ['default < ./app']],
    ['const k = 1; export default k;', ['default']],
    ['const k = 1; export { k as j };', ['j']],
    ['function k() {}\nexport = k;', ['export=']],
    ['export namespace N { export const z = 1 }', ['N']],
    ['export declare namespace A.B {}', ['A.B']],
    ['export import P = N.z;', ['P']],
    ['export function f(): void;\nexport function f(a?: string): void {}', ['f']],
    ['export default function f() {}', []],
    ['export const a = 1;', []],
    ["import './a';", []],
  ])('lists what %s names', (source, expected) => {
    expect(named(source)).toEqual(expected);
  });

  it('gives the modules everything is exported from apart from the names', () => {
    expect(listOf("export * from './a';\nexport type * from './b';\nexport { c } from './c';")).toMatchObject({
      stars: ['./a', './b'],
      listed: [{ name: 'c' }],
    });
  });

  it('says what is written, on one line and without a body', () => {
    const signatures = listOf("export type { A as B } from './a';\nexport namespace N {\n  export const z = 1;\n}\nexport import P = N.z;").listed.map((e) => e.signature);

    expect(signatures).toEqual(["export type { A as B } from './a'", 'export namespace N', 'export import P = N.z']);
  });
});
