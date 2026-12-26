import type { SyntaxNode, Tree } from './syntax-tree.js';

/** A name a file exports without declaring it in a statement of its own that the index has a chunk for. */
export interface ListedExport {
  readonly name: string;
  /** What is written, on one line and without a body. */
  readonly signature: string;
  readonly line: number;
  readonly kind: 're-export' | 'default' | 'namespace' | 'alias' | 'function';
  /** The module it comes from, as written. Absent when it is this file's own. */
  readonly from?: string;
}

export interface ExportList {
  readonly listed: readonly ListedExport[];
  /** Modules of `export * from`, as written: all they export is exported here too. */
  readonly stars: readonly string[];
}

/** The name TypeScript itself gives to what `export = x` exports. */
const EXPORT_EQUALS = 'export=';

/**
 * What a file exports by naming it (D361): `export { x } from`, `export { x }`,
 * `export default x`, `export = x`, `export import x =`, and namespaces and
 * overloads, whose chunks carry no name. Read from the tree and not from the index, which keeps
 * most of these as links and not as declarations.
 */
export function listExports(tree: Tree): ExportList {
  const imported = importedNames(tree.rootNode);
  const listed: ListedExport[] = [];
  const stars: string[] = [];
  for (const statement of tree.rootNode.children) {
    if (statement.type !== 'export_statement') continue;
    const line = statement.startLine;
    const source = moduleOf(statement);
    const has = (type: string): boolean => statement.children.some((child) => child.type === type);
    const clause = statement.children.find((child) => child.type === 'export_clause');
    const wholeModule = statement.children.find((child) => child.type === 'namespace_export');
    const type = has('type') ? 'type ' : '';

    if (clause !== undefined) {
      for (const specifier of clause.children) {
        const local = specifier.childForFieldName('name')?.text;
        if (specifier.type !== 'export_specifier' || local === undefined) continue;
        const from = source ?? imported.get(local);
        listed.push({
          name: unquoted(specifier.childForFieldName('alias')?.text ?? local),
          signature: `export ${type}{ ${specifier.text} }${source === undefined ? '' : ` from '${source}'`}`,
          line,
          ...(from === undefined ? { kind: 'alias' } : { kind: 're-export', from }),
        });
      }
    } else if (source !== undefined) {
      const name = wholeModule?.children.at(-1)?.text;
      if (name === undefined) stars.push(source);
      else listed.push({ name: unquoted(name), signature: `export ${type}* as ${name} from '${source}'`, line, kind: 're-export', from: source });
    } else if (has('default') || has('=')) {
      const value = statement.children.find((child) => child.type === 'identifier');
      if (value === undefined) continue;
      const from = imported.get(value.text);
      listed.push({
        name: has('default') ? 'default' : EXPORT_EQUALS,
        signature: has('default') ? `export default ${value.text}` : `export = ${value.text}`,
        line,
        kind: 'default',
        ...(from === undefined ? {} : { from }),
      });
    } else if (has('function_signature')) {
      const overload = statement.children.find((child) => child.type === 'function_signature');
      const name = overload?.childForFieldName('name')?.text;
      if (overload === undefined || name === undefined) continue;
      listed.push({ name, signature: overload.text.replace(/;$/, ''), line, kind: 'function' });
    } else {
      const inner = statement.children.map((child) => (child.type === 'ambient_declaration' ? child.children.find(isNamespace) ?? child : child));
      const declared = inner.find((child) => isNamespace(child) || child.type === 'import_alias');
      const name = declared?.childForFieldName('name') ?? declared?.children.find((child) => child.type === 'identifier');
      if (declared === undefined || name === undefined || name.type === 'string') continue;
      const [header = ''] = statement.text.split('{', 1);
      listed.push({ name: name.text, signature: header.trim().replace(/;$/, ''), line, kind: isNamespace(declared) ? 'namespace' : 'alias' });
    }
  }
  return { listed, stars };
}

function isNamespace(node: SyntaxNode): boolean {
  return node.type === 'internal_module' || node.type === 'module';
}

/** Local name to module, for every import of `root`. */
function importedNames(root: SyntaxNode): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const statement of root.children) {
    const source = statement.type === 'import_statement' ? moduleOf(statement) : undefined;
    const clause = statement.children.find((child) => child.type === 'import_clause');
    if (source === undefined || clause === undefined) continue;
    for (const part of clause.children) {
      if (part.type === 'identifier') found.set(part.text, source);
      if (part.type === 'namespace_import') found.set(part.children.at(-1)?.text ?? '', source);
      if (part.type !== 'named_imports') continue;
      for (const specifier of part.children) {
        const local = specifier.childForFieldName('alias') ?? specifier.childForFieldName('name');
        if (local !== null) found.set(local.text, source);
      }
    }
  }
  return found;
}

function moduleOf(statement: SyntaxNode): string | undefined {
  const source = statement.childForFieldName('source')?.text;
  return source === undefined ? undefined : unquoted(source);
}

/** `export { x as 'a-b' }` names it with a string. */
function unquoted(text: string): string {
  return /^(['"]).*\1$/s.test(text) ? text.slice(1, -1) : text;
}
