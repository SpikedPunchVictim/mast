import type { Tree as NativeTree } from 'tree-sitter';

const NO_CHILDREN: readonly SyntaxNode[] = [];

/** What a parsed source is, copied out of tree-sitter ({@link copyTree}). */
export interface Tree {
  readonly rootNode: SyntaxNode;
  /** Whether any of the source could not be parsed. */
  readonly hasError: boolean;
}

/** One node of a {@link Tree}. Each member says what tree-sitter's member of that name says. */
export class SyntaxNode {
  /** In source order, the root first. Unique within its tree. */
  readonly id: number;
  readonly type: string;
  readonly isNamed: boolean;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly parent: SyntaxNode | null;
  readonly tree: CopiedTree;
  private readonly field: string | null;
  private readonly position: number;
  private childNodes: SyntaxNode[] | undefined;
  private named: readonly SyntaxNode[] | undefined;

  constructor(tree: CopiedTree, id: number, kind: NodeKind, startIndex: number, endIndex: number, field: string | null, parent: SyntaxNode | null) {
    this.id = id;
    this.type = kind.type;
    this.isNamed = kind.isNamed;
    this.startIndex = startIndex;
    this.endIndex = endIndex;
    this.parent = parent;
    this.tree = tree;
    this.field = field;
    this.childNodes = undefined;
    this.named = undefined;
    this.position = parent === null ? 0 : parent.adopt(this);
  }

  get children(): readonly SyntaxNode[] {
    return this.childNodes ?? NO_CHILDREN;
  }

  get namedChildren(): readonly SyntaxNode[] {
    if (this.childNodes === undefined) return NO_CHILDREN;
    return (this.named ??= this.childNodes.filter((child) => child.isNamed));
  }

  get text(): string {
    return this.tree.source.slice(this.startIndex, this.endIndex);
  }

  /** The line the node starts on, the first being 1. */
  get startLine(): number {
    return this.tree.lineAt(this.startIndex);
  }

  /** The line the node ends on, the first being 1. */
  get endLine(): number {
    return this.tree.lineAt(this.endIndex);
  }

  get previousSibling(): SyntaxNode | null {
    return this.parent?.children[this.position - 1] ?? null;
  }

  get previousNamedSibling(): SyntaxNode | null {
    let before = this.previousSibling;
    while (before !== null && !before.isNamed) before = before.previousSibling;
    return before;
  }

  /** The first child the grammar gives this field name. */
  childForFieldName(name: string): SyntaxNode | null {
    if (this.childNodes === undefined) return null;
    for (const child of this.childNodes) if (child.field === name) return child;
    return null;
  }

  /** Takes `child` in as the last child so far, and says which one it is. */
  private adopt(child: SyntaxNode): number {
    return (this.childNodes ??= []).push(child) - 1;
  }
}

/** What the grammar says of every node with one type id. */
export interface NodeKind {
  readonly type: string;
  readonly isNamed: boolean;
}

/** What one grammar's ids stand for, filled in as they are met. */
export interface GrammarNames {
  readonly kinds: Map<number, NodeKind>;
  readonly fields: Map<number, string>;
}

class CopiedTree implements Tree {
  readonly rootNode: SyntaxNode;
  private lineStarts: readonly number[] | undefined;

  constructor(readonly source: string, native: NativeTree, names: GrammarNames) {
    this.hasError = native.rootNode.hasError;
    this.rootNode = this.copy(native, names);
  }

  readonly hasError: boolean;

  /** The line that the character at `index` is on, the first being 1. */
  lineAt(index: number): number {
    const starts = (this.lineStarts ??= lineStartsOf(this.source));
    let low = 0;
    let high = starts.length;
    while (high - low > 1) {
      const middle = (low + high) >>> 1;
      if ((starts[middle] ?? Infinity) <= index) low = middle;
      else high = middle;
    }
    return low + 1;
  }

  private copy(native: NativeTree, names: GrammarNames): SyntaxNode {
    const cursor = native.walk();
    let count = 0;
    const take = (parent: SyntaxNode | null): SyntaxNode => {
      const typeId = cursor.nodeTypeId;
      let kind = names.kinds.get(typeId);
      if (kind === undefined) names.kinds.set(typeId, (kind = { type: cursor.nodeType, isNamed: cursor.nodeIsNamed }));
      const fieldId = cursor.currentFieldId as number | undefined; // declared as always there, and is not
      let field: string | null = null;
      if (fieldId !== undefined) {
        field = names.fields.get(fieldId) ?? cursor.currentFieldName;
        names.fields.set(fieldId, field);
      }
      return new SyntaxNode(this, count++, kind, cursor.startIndex, cursor.endIndex, field, parent);
    };
    const root = take(null);
    let at: SyntaxNode | null = cursor.gotoFirstChild() ? root : null;
    while (at !== null) {
      const node = take(at);
      if (cursor.gotoFirstChild()) {
        at = node;
        continue;
      }
      while (at !== null && !cursor.gotoNextSibling()) {
        cursor.gotoParent();
        at = at.parent;
      }
    }
    return root;
  }
}

/** The tree-sitter grammar counts a line at each line feed and at nothing else. */
function lineStartsOf(source: string): readonly number[] {
  const starts = [0];
  for (let at = source.indexOf('\n'); at !== -1; at = source.indexOf('\n', at + 1)) starts.push(at + 1);
  return starts;
}

/**
 * Copies a tree out of tree-sitter into plain objects, in one walk.
 *
 * Every member read of a tree-sitter node is a call into the binding, and every
 * node it hands out is an object the garbage collector has to track apart. The
 * extractors read most nodes many times: that was nine tenths of what
 * extracting a file cost, and parsing it one twentieth. The copy costs about
 * twice what the parse does (T-21).
 */
export function copyTree(source: string, native: NativeTree, names: GrammarNames): Tree {
  return new CopiedTree(source, native, names);
}
