import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** `import`, `import type`, `require` and `import()` all write the module's name in quotes. */
const NAMES_TREE_SITTER = /['"]tree-sitter[\w/-]*['"]/;

/** The product's files that load tree-sitter or a grammar of it, relative to `src/`. */
function filesLoadingTreeSitter(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && !path.split(sep).includes('__tests__'))
    .filter((path) => NAMES_TREE_SITTER.test(readFileSync(join(SRC, path), 'utf8')))
    .map((path) => path.split(sep).join('/'))
    .sort();
}

/**
 * Everything else reads mast's own copy of the tree (`syntax-tree.ts`), so that another
 * parser is a change to these two files and to the extractor that knows the grammar's
 * node names. If this fails, take what you need from `parser.ts`.
 */
describe('tree-sitter', () => {
  it('is loaded by the parser module and the tree copy, and by nothing else', () => {
    expect(filesLoadingTreeSitter()).toEqual(['ast/parser.ts', 'ast/syntax-tree.ts']);
  });

  it.each([
    "import Parser from 'tree-sitter';",
    "import type { Tree } from \"tree-sitter\";",
    "const g = require('tree-sitter-typescript') as Grammars;",
    "const p = await import('tree-sitter');",
    "import ts from 'tree-sitter-typescript/bindings/node';",
  ])('is noticed in: %s', (line) => {
    expect(line).toMatch(NAMES_TREE_SITTER);
  });
});
