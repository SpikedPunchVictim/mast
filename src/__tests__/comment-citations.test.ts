// The machinery behind the code-comment half of the citation rule. These are the
// cases the cheap tests get wrong, and each one is a way a scanner would report a
// citation that is not there — or miss one that is.

import { describe, it, expect } from 'vitest';
import { citationsInCodeComments, commentMasks, commentOnly } from './comment-citations.js';

/** Whether each character of `line` (of a one-line source) is inside a comment. */
function maskOf(source: string): Uint8Array {
  return commentMasks(source)[0] as Uint8Array;
}

describe('commentMasks', () => {
  it('marks a line comment from its `//` to the end of the line', () => {
    const mask = maskOf('const a = 1; // see Foo.ts:12');

    expect(commentOnly('const a = 1; // see Foo.ts:12', mask).trim()).toBe('// see Foo.ts:12');
  });

  it('does not open a comment at a `//` inside a string literal', () => {
    const line = 'const url = "http://example.com/Foo.ts:12";';
    const mask = maskOf(line);

    // Nothing on this line is a comment, so the path:line in the string is data.
    expect(commentOnly(line, mask).trim()).toBe('');
  });

  it('does not desync when a quote appears inside a comment', () => {
    const line = "// it's a trap: see Foo.ts:12";
    const mask = maskOf(line);

    expect(commentOnly(line, mask).trim()).toBe(line);
  });

  it('marks a block comment body, including a line whose first character is `*`', () => {
    const source = '/*\n * see Foo.ts:12\n */\nconst a = 1;';
    const masks = commentMasks(source);

    expect(commentOnly(' * see Foo.ts:12', masks[1]).trim()).toBe('* see Foo.ts:12');
    expect(commentOnly(' */', masks[2]).trim()).toBe('*/');
    expect(commentOnly('const a = 1;', masks[3]).trim()).toBe('');
  });

  it('reads a line that starts with `*` as code when no comment is open', () => {
    const line = '* see Foo.ts:12';
    const mask = maskOf(line);

    // A multiplication continuation, not a block-comment body: nothing is open.
    expect(commentOnly(line, mask).trim()).toBe('');
  });

  it('closes a block comment and marks the code after it as code', () => {
    const line = '/* note Foo.ts:12 */ const a = 1;';
    const mask = maskOf(line);

    expect(commentOnly(line, mask).trim()).toBe('/* note Foo.ts:12 */');
  });
});

describe('citationsInCodeComments', () => {
  it('reports a citation in a comment, with its line', () => {
    const source = ['const a = 1;', '// see `src/graph/populate.ts:2446` for the walk.'].join('\n');

    expect(citationsInCodeComments('x.ts', source)).toEqual(['x.ts:2  src/graph/populate.ts:2446']);
  });

  it('reports nothing for a citation in a string literal, which is data', () => {
    const source = 'const id = "src/graph/populate.ts:2446";';

    expect(citationsInCodeComments('x.ts', source)).toEqual([]);
  });

  it('reports the comment\'s citation on a line of code, and not the code\'s own', () => {
    // The code half is data — here a literal that happens to look like a citation —
    // and the comment half is still a citation. Both spellings are different
    // paths, so which one came back says which half was read.
    const source = 'const key = "src/a.ts:12"; // built from `src/b.ts:99` above';

    expect(citationsInCodeComments('x.ts', source)).toEqual(['x.ts:1  src/b.ts:99']);
  });

  it('reads a multi-number coordinate as one citation', () => {
    const source = '// `mcp/tools/_helpers.ts:50,66` — see there';

    expect(citationsInCodeComments('x.ts', source)).toEqual(['x.ts:1  mcp/tools/_helpers.ts:50,66']);
  });

  it('reports nothing for a stack frame, which is pasted output', () => {
    const source = '//     at Object.<anonymous> (src/index.ts:366:11)';

    expect(citationsInCodeComments('x.ts', source)).toEqual([]);
  });

  it('reports the prose and reference spellings the first sweep missed', () => {
    const source = ['// Row M5 (line 25), deferred;', '// ADR 021:125, "Not decided here".'].join('\n');

    expect(citationsInCodeComments('x.ts', source)).toEqual(['x.ts:1  (line 25', 'x.ts:2  ADR 021:125']);
  });

  it('reports nothing on a line with no comment at all', () => {
    const source = 'const a = 1;';

    expect(citationsInCodeComments('x.ts', source)).toEqual([]);
  });
});
