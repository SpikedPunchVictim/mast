import { describe, expect, it } from 'vitest';
import { FILE_TOP_LEVEL } from '../../types.js';
import { parseSource } from '../../parser.js';
import { extractEdges } from '../typescript.js';

// ---------------------------------------------------------------------------
// R-15. A call written outside every declaration mast has a row for is made
// by the file as it loads. Its caller is the file's own row.
// ---------------------------------------------------------------------------

const IMPORT = `import { register } from './registry.js';\n`;

function callers(code: string): readonly string[] {
  const src = IMPORT + code;
  return extractEdges(parseSource(src, '.ts'), '/p/src/a.ts', src)
    .filter((e) => e.edgeType === 'POTENTIAL_CALL' && e.toName === 'register')
    .map((e) => `${e.fromName}@${String(e.callLine)}`);
}

describe('the caller of a call written at the top level of a file', () => {
  it.each([
    ['a statement', `register('a');`],
    ['the value of a constant', `export const a = register('a');`],
    ['a callback given to a call that names nothing indexed', `[1].forEach(() => register('a'));`],
    ['a default export that is an expression', `export default register('a');`],
    ['an if statement', `if (process.env.X) register('a');`],
    ['a namespace block', `export namespace N { register('a'); }`],
    ['a field of an object constant', `const o = { a: register('a') };`],
  ])('is the file, for %s', (_, code) => {
    expect(callers(code)).toEqual([`${FILE_TOP_LEVEL}@2`]);
  });

  it.each([
    ['a function', `function f() { register('a'); }`, 'f'],
    ['a constant that holds a function', `const f = () => { register('a'); };`, 'f'],
    ['a method', `class C { m() { register('a'); } }`, 'C.m'],
    ['a class field', `class C { x = register('a'); }`, 'C'],
  ])('is still %s when written in one', (_, code, name) => {
    expect(callers(code)).toEqual([`${name}@2`]);
  });

  it('is not given in a file the parser could not read: a function cut short leaves its body at the top level', () => {
    expect(callers(`function f( {\n  register('a');\n}\nregister('b');`)).toEqual([]);
  });

  // tree-sitter-typescript reads some valid code as an error (D340). One that
  // stays inside the function it is in says nothing about the code around it.
  it.each([
    ['an object type before a template', 'function f() { return sql<{ p: string }>`a`; }'],
    ['a variable named using at the start of a statement', 'function f(a: string[]) {\n  const using = a;\n  return using.filter((x) => x);\n}'],
    ['a call cut short inside a closed function', 'function f() {\n  foo(;\n}'],
  ])('is the file, after a function with %s', (_, code) => {
    expect(callers(`${code}\nregister('b');`)).toEqual([`${FILE_TOP_LEVEL}@${String(2 + code.split('\n').length)}`]);
  });

  it.each([
    ['a function that is never closed', `function f() {\n  register('a');\nregister('b');`],
    ['a brace too many', `function f() { if (x) } register('a'); }\nregister('b');`],
    ['a quote that is never closed', `@register('a')\nexport class C {\n  @register('b')\n  m() {\n    return f(() => new E('test));\n  }\n}\n`],
    ['a class that is never closed', `class C { m() { register('a'); }\nregister('b');`],
  ])('is not given in a file with %s', (_, code) => {
    expect(callers(code).filter((caller) => caller.startsWith(FILE_TOP_LEVEL))).toEqual([]);
  });
});
