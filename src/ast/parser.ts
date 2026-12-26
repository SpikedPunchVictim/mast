import { createRequire } from 'node:module';
import { copyTree, type GrammarNames, type Tree } from './syntax-tree.js';

// tree-sitter ships a CJS-only native addon; createRequire loads it from ESM.
const require = createRequire(import.meta.url);

// `tree-sitter` ships its own TypeScript declarations (Tree, SyntaxNode, …), so
// the Parser class is fully typed. The grammar package `tree-sitter-typescript`
// ships no declarations. Derive the Language type from setLanguage's own
// parameter rather than importing Parser.Language directly — ESM + `export =`
// does not allow that namespace member import.
const Parser = require('tree-sitter') as typeof import('tree-sitter');
type Language = NonNullable<Parameters<InstanceType<typeof Parser>['setLanguage']>[0]>;
const { typescript: tsGrammar, tsx: tsxGrammar } = require('tree-sitter-typescript') as {
  typescript: Language;
  tsx: Language;
};

export type { Tree, SyntaxNode } from './syntax-tree.js';

const tsNames: GrammarNames = { kinds: new Map(), fields: new Map() };
const tsxNames: GrammarNames = { kinds: new Map(), fields: new Map() };

/**
 * The files JSX may be written in. In any of them `<T>x` is JSX and no type
 * assertion, and JavaScript has none to lose; a `.ts` file does (D362).
 */
const JSX_EXTENSIONS: ReadonlySet<string> = new Set(['.tsx', '.jsx', '.js', '.mjs', '.cjs']);

// The LanguageExtractor contract lives in ../extractor.ts. It is deliberately
// parser-agnostic — tree-sitter is an implementation detail of the extractors
// that need it — so this module only exposes parsing helpers.

/** Parse a source file with tree-sitter, returning the syntax tree. */
export function parseSource(src: string, extension: string): Tree {
  const parser = new Parser();
  // setLanguage accepts an opaque native grammar object (typed `any` upstream).
  const isJsx = JSX_EXTENSIONS.has(extension);
  parser.setLanguage(isJsx ? tsxGrammar : tsGrammar);
  return copyTree(src, parser.parse(src), isJsx ? tsxNames : tsNames);
}
