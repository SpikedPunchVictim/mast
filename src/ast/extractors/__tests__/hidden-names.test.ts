import { describe, expect, it } from 'vitest';
import { parseSource } from '../../parser.js';
import { extractEdges } from '../typescript.js';

// A name that means something nearer the call than what the file declares or
// imports under it is not linked to the latter.

const IMPORTS = `import { go, Tool } from './b.js';\n`;

function calls(code: string): readonly string[] {
  const src = IMPORTS + code;
  return extractEdges(parseSource(src, '.ts'), '/p/src/a.ts', src)
    .filter((e) => e.edgeType === 'POTENTIAL_CALL')
    .map((e) => `${e.fromName}->${e.toName}`);
}

describe('a call from one block of a namespace (D372)', () => {
  it.each([
    ['to a function another block exports', 'namespace N { export function go() {} }\nnamespace N { export function use() { go(); } }'],
    ['to a constant another exported block exports', 'export namespace N { export const go = () => 1; }\nexport namespace N { go(); }'],
    ['to a namespace function, one level down', 'namespace O { namespace N { export function go() {} }\nnamespace N { go(); } }'],
  ])('is not linked to an import of the same name, %s', (_, code) => {
    expect(calls(code)).toEqual([]);
  });

  it.each([
    ['another block keeps to itself', 'namespace N { function go() {} }\nnamespace N { go(); }'],
    ['a namespace of another name exports', 'namespace M { export function go() {} }\nnamespace N { go(); }'],
  ])('is linked to the import when the name is one %s', (_, code) => {
    expect(calls(code)).toEqual(['<top level>->go']);
  });
});

describe('a call on a constant with a cast (D373)', () => {
  it.each([
    ['a type parameter', 'function f<Tool extends { run(): void }>(raw: unknown) { const x = raw as Tool; x.run(); }'],
    ['a type declared in the function', 'function f(raw: unknown) { interface Tool { run(): void } const x = raw as Tool; x.run(); }'],
  ])('is not linked to an imported class where the name is %s', (_, code) => {
    expect(calls(code)).toEqual([]);
  });

  it('is linked to the imported class otherwise', () => {
    expect(calls('function f(raw: unknown) { const x = raw as Tool; x.run(); }')).toEqual(['f->Tool.run']);
  });
});

describe('a call in the static block of a class (D381)', () => {
  it('has the class as its caller', () => {
    expect(calls('class A {\n  static { go(); }\n}')).toEqual(['A->go']);
  });

  it('reads this as the class', () => {
    expect(calls('class A {\n  static make() {}\n  static { this.make(); }\n}')).toEqual(['A->A.make']);
  });
});
