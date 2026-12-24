import { createRequire } from 'node:module';
import type { SyntaxNode as NativeNode, Tree as NativeTree } from 'tree-sitter';
import { describe, expect, it } from 'vitest';
import { parseSource, type SyntaxNode } from '../parser.js';

const require = createRequire(import.meta.url);
const Parser = require('tree-sitter') as typeof import('tree-sitter');
const grammars = require('tree-sitter-typescript') as { typescript: Language; tsx: Language };

type Language = NonNullable<Parameters<InstanceType<typeof Parser>['setLanguage']>[0]>;

function nativeTree(source: string, extension: string): NativeTree {
  const parser = new Parser();
  parser.setLanguage(extension === '.tsx' ? grammars.tsx : grammars.typescript);
  return parser.parse(source);
}

const FIELDS = ['name', 'body', 'value', 'type', 'function', 'object', 'property', 'left', 'right', 'parameters', 'return_type', 'condition', 'arguments', 'constructor', 'source', 'alias', 'pattern', 'index', 'operator', 'argument', 'decorator', 'type_arguments', 'consequence', 'alternative'];

/**
 * Everything the extractors read of one node, with other nodes named by where
 * they are. A field is only compared where it is a child: for the parts of
 * `typeof import('y')` and of a negative number type, tree-sitter's lookup
 * returns a grandchild, and the copy none. No extraction differed by it over
 * the files of nest, n8n, mast and VS Code (T-21).
 */
function described(node: NativeNode | SyntaxNode, startLine: number, endLine: number) {
  const spot = (other: NativeNode | SyntaxNode | null): string | null => (other === null ? null : `${other.type} ${String(other.startIndex)}-${String(other.endIndex)}`);
  return {
    spot: spot(node), text: node.text, isNamed: node.isNamed, startLine, endLine, parent: spot(node.parent),
    children: node.children.map(spot), named: node.namedChildren.map(spot),
    previous: spot(node.previousSibling), previousNamed: spot(node.previousNamedSibling),
    fields: FIELDS.map((field) => spot(node.childForFieldName(field))).map((found) => (node.children.some((child) => spot(child) === found) ? found : null)),
  };
}

type Described = ReturnType<typeof described>;

function allNative(node: NativeNode): Described[] {
  return [described(node, node.startPosition.row + 1, node.endPosition.row + 1), ...node.children.flatMap(allNative)];
}

function allCopied(node: SyntaxNode): Described[] {
  return [described(node, node.startLine, node.endLine), ...node.children.flatMap(allCopied)];
}

const SOURCES: Record<string, readonly [source: string, extension: string]> = {
  'an empty file': ['', '.ts'],
  'only a comment': ['// nothing\n', '.ts'],
  'a class with everything': ["import def, { a as b, type C } from './x.js';\nexport * as ns from './y.js';\n@Dec({ a: 1 })\nexport abstract class A<T extends B = C> extends ns.D<T> implements E, F {\n  static #x?: string = 'a';\n  constructor(private readonly db: Db, ...rest: number[]) { super(); }\n  get v(): this is T { return this.#x!; }\n  async *m<U>(this: A<U>, { a, b: [c] }: O = {}): AsyncGenerator<U> { yield* this.n?.(c)?.[0]`t${a}`; }\n}\n", '.ts'],
  'comments between the parts of a node': ['function /* a */ f /* b */ (/* c */ x /* d */: /* e */ number /* f */) /* g */ : /* h */ void /* i */ {\n  // j\n  if (/* k */ x) /* l */ g(/* m */); /* n */ else /* o */ h();\n}\n', '.ts'],
  'syntax errors and a missing token': ['class { x( = ;\nfunction f( { return a.; }\nconst y = [1, 2\nlet = = 3 }}}', '.ts'],
  'characters outside of the basic plane, and a byte order mark': ["\ufeffconst s = '🎉 日本語 é';\nexport const 変数 = s.length; // 🎉\nf('🎉');\n", '.ts'],
  'a lone surrogate': ["const s = '\ud800';\nexport const t = s;\n", '.ts'],
  'Windows and old Mac line ends': ['const a = 1;\r\nfunction f() {\r\n  return `x\r\ny`;\r\n}\rconst b = 2;\r\n', '.ts'],
  'JSX': ["export const V = <T,>(p: P<T>) => <><a.b c={p.d} {...p}>text {p.e?.map((x) => <i key={x} />)}</a.b></>;\n", '.tsx'],
  'types': ["declare module 'm' { export namespace N.O { type T<K> = { readonly [P in keyof K]?: K[P] extends infer U ? U : never } | [a: string, b?: number]; } }\ndeclare global { interface Window { x: typeof import('y') } }\nenum E { A = 1, B }\nexport = E;\n", '.ts'],
  'a file longer than the 32,768 characters read at once': [Array.from({ length: 1_500 }, (_, i) => `export function f${String(i)}(): number { return ${String(i)}; }\n`).join(''), '.ts'],
};

describe('a copied syntax tree', () => {
  it.each(Object.entries(SOURCES))('says of every node what tree-sitter says: %s', (_name, [source, extension]) => {
    const native = nativeTree(source, extension);

    const copied = parseSource(source, extension);

    expect(copied.hasError).toBe(native.rootNode.hasError);
    expect(allCopied(copied.rootNode)).toEqual(allNative(native.rootNode));
  });

  // tree-sitter's own nodes do not: it holds them weakly, and code that
  // compared them answered by when the garbage collector ran (D324).
  it('hands out one object for a node, however it is reached', () => {
    const call = parseSource('f(a.b);', '.ts').rootNode.children[0]?.children[0];

    const reached = [call?.childForFieldName('arguments')?.parent, call?.children[1]?.previousSibling?.parent, call?.namedChildren[0]?.parent];

    expect(call).toBeDefined();
    expect(reached.every((node) => node === call)).toBe(true);
  });

  it('gives each node an id of its own', () => {
    const ids: number[] = [];
    const visit = (node: SyntaxNode): void => { ids.push(node.id); node.children.forEach(visit); };

    visit(parseSource('f(a.b);', '.ts').rootNode);

    expect(new Set(ids).size).toBe(ids.length);
  });
});
