import type { SyntaxNode, Tree } from './syntax-tree.js';

/**
 * Whether code written inside a declaration may stand at the top level of
 * `tree`, because the parser could not read some of the source.
 *
 * A parse error alone does not say so: tree-sitter-typescript reads some valid
 * code as an error (an object type before a template, D340), and an error that
 * stays inside one body leaves the code around it where it was written. The
 * bodies themselves are in doubt when the error is at the top level, or when
 * a brace is missing or is inside an error without its partner.
 */
export function mayHaveLooseBodies(tree: Tree): boolean {
  return tree.hasError && hasLooseBrace(tree.rootNode);
}

function hasLooseBrace(node: SyntaxNode): boolean {
  if (isMissingBrace(node)) return true;
  if (node.type === 'ERROR' && (isAtTopLevel(node) || !hasPairedBraces(node))) return true;
  return node.children.some(hasLooseBrace);
}

/** In a file it could make nothing of, the parser gives the error as the root. */
function isAtTopLevel(node: SyntaxNode): boolean {
  return node.parent === null || node.parent.parent === null;
}

/** The parser puts a token that is not in the source where it expected one, with no width. */
function isMissingBrace(node: SyntaxNode): boolean {
  return (node.type === '{' || node.type === '}') && node.startIndex === node.endIndex;
}

function hasPairedBraces(node: SyntaxNode): boolean {
  let open = 0;
  let isPaired = true;
  const count = (at: SyntaxNode): void => {
    if (at.type === '{' || at.type === '${') open++;
    else if (at.type === '}' && --open < 0) isPaired = false;
    at.children.forEach(count);
  };
  count(node);
  return isPaired && open === 0;
}
