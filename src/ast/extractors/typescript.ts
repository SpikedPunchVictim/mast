import { identifiersIn } from '../identifier.js';
import { mayHaveLooseBodies } from '../unreadable-code.js';
import { createHash } from 'node:crypto';
import { basename, extname } from 'node:path';
import { parseSource, type Tree, type SyntaxNode } from '../parser.js';
import type { LanguageExtractor, FileExtraction, ExtractorOptions, IdentifierRow, StarReExportRecord } from '../extractor.js';
import type { CallbackParameter, ChainStep, Chunk, ChunkType, ClassFieldNames, EventSignature, Language, MadeBy, ObjectProperty, ParamSignature, StepArgument, SymbolFields, SymbolRecord, ImportRecord, EdgeRecord, CallerResolution, ParamEntry, TypedMember } from '../types.js';
import { FILE_TOP_LEVEL, FILE_TOP_LEVEL_LINE, RETURNED, TYPED_AS, UNION_SEPARATOR, UNLISTED_MEMBERS, UNNAMED_MEMBERS, UNNAMED_PARENT, UNTYPED, WHOLE_MODULE } from '../types.js';
import { LocalTypeEnvironment } from '../../graph/local-type-env.js';
import { getImportResolver } from '../../indexer/import-resolver.js';

// ---------------------------------------------------------------------------
// TypeScriptExtractor
// ---------------------------------------------------------------------------

/**
 * TypeScript/JavaScript chunk extractor.
 *
 * Implements §10.1 chunking strategy and §10.2 signature extraction.
 * Handles class decomposition (shell + method chunks) and the two-pass
 * walk for `is_exported` detection. tree-sitter parsing is internal —
 * callers only see the `LanguageExtractor` contract.
 */
export class TypeScriptExtractor implements LanguageExtractor {
  readonly language = 'typescript';
  // `.mjs`/`.cjs` are not in `DEFAULT_FILE_EXTENSIONS`, so a project opts into
  // them; without them here, naming one made every such file a parse error
  // ("No extractor registered for extension"), which is a worse answer than
  // "not indexed" (D181).
  readonly extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'] as const;

  extract(src: string, filePath: string, fileMtime: number, options: ExtractorOptions): FileExtraction {
    const extension = extname(filePath);
    const tree = parseSource(src, extension);
    const rawChunks = this.extractChunks(tree, src, filePath, fileMtime, options.contextLines, options.chunkSplitThreshold);

    // extractChunks stamps the extension-derived language on each chunk, but
    // the extractor's own `language` is always 'typescript' — derive the
    // file-level value from the extension so `.js`/`.jsx` filters work.
    const language = languageFromExt(extension);
    const chunks = rawChunks;

    // Resolve each import specifier to a real indexed file (§13.7): relative
    // probing, tsconfig aliases, workspace packages, symlink realpath.
    const resolver = getImportResolver(options.projectRoot);
    const imports = extractImports(tree, filePath).map((imp) => {
      const r = resolver.resolve(imp.module, filePath);
      return { ...imp, isExternal: r.isExternal, resolvedPath: r.resolvedPath };
    });

    // Re-exports (§10.1): named ones become exported marker symbols (kind
    // 'export') plus RE_EXPORTS edges so rename impact can find barrels; star
    // ones become file-level re_export_files records (no per-symbol identity).
    const reExports = extractReExports(tree);
    const markerSymbols: SymbolRecord[] = reExports.named.map((r) => ({
      name: r.exportedName,
      kind: 'export',
      line: r.line,
      isExported: true,
      declarationHash: null,
      bodyHash: null,
    }));
    const reExportEdges: EdgeRecord[] = reExports.named.map((r) => ({
      fromName: r.exportedName,
      toName: r.sourceName,
      edgeType: 'RE_EXPORTS',
      // Same resolver call already made for imports/starReExports above — the
      // file evidence `insertEdges` needs to scope this edge to the module the
      // re-export actually names (Task 0 fix, see EdgeRecord.toResolvedPath).
      toResolvedPath: resolver.resolve(r.module, filePath).resolvedPath,
    }));
    const starReExports: StarReExportRecord[] = reExports.stars.map((s) => ({
      module: s.module,
      resolvedPath: resolver.resolve(s.module, filePath).resolvedPath,
      line: s.line,
    }));

    // The default export has a name of its own, and `default` finds it by this
    // flag. Every top-level row of the name: a class merged with an interface
    // is exported as both (D148).
    const defaultName = defaultExportName(nodeChildren(tree.rootNode), filePath);
    const symbols = [
      ...symbolsFromChunks(chunks).map((s) => (s.name === defaultName ? { ...s, isDefaultExport: true as const } : s)),
      ...markerSymbols,
    ];
    // `export { a as b }` of a declaration of this file. Only where `a` has a
    // row: that is when `b` was given one beside it.
    const localAliasRecords: EdgeRecord[] = localExportAliases(nodeChildren(tree.rootNode))
      .filter(({ local }) => symbols.some((s) => s.name === local && s.kind !== 'export'))
      .map(({ local, alias }) => ({ fromName: alias, toName: local, edgeType: 'RE_EXPORTS', localAlias: true }));
    // A `declare module` block names its module as an import does; the record
    // carries the file it resolves to, so the store need not resolve it again.
    const placedEdges = extractEdges(tree, filePath, src).map((e) =>
      e.member?.augments === true ? { ...e, toResolvedPath: resolver.resolve(e.toName, filePath).resolvedPath } : e);
    const edges = [...placedEdges, ...reExportEdges, ...localAliasRecords];
    if (edges.some((e) => e.fromName === FILE_TOP_LEVEL)) {
      symbols.push({ name: FILE_TOP_LEVEL, kind: 'module', line: FILE_TOP_LEVEL_LINE, isExported: false, declarationHash: null, bodyHash: null });
    }

    // F5 (Stage 3): qualified compounds ("Class.method") for identifier_fts.
    // `searchIdentifiers` phrase-quotes its query term, and identifier_fts'
    // unicode61 tokenizer treats '.' as a separator, so a query for a
    // qualified method name only matches a row whose identifiers column has
    // the class/method tokens ADJACENT — which the bare-identifier bag below
    // essentially never produces (the chunk text rarely repeats "Class"
    // immediately followed by "method"). Deriving the compounds from `edges`
    // (rather than re-walking the AST) rides the SAME resolution already
    // computed by `extractEdges`/`LocalTypeEnvironment` — no parallel
    // mechanism, and a receiver `extractEdges` could not statically link
    // (DI/factory calls, §10.3.1's documented gap) correctly contributes
    // nothing here either, since no POTENTIAL_CALL edge exists for it.
    const qualifiedMentionsByFromName = new Map<string, string[]>();
    for (const e of edges) {
      // `toName` is qualified ("Type.method") only for a receiver-based call
      // (LocalTypeEnvironment.resolveCall's `${binding.type}.${method}` path)
      // — a bare call (import/same_file resolution) has no receiver and
      // therefore no dot. PARENT_OF/EXTENDS/etc. use a different fromName
      // scope (the class itself, not a method body) and must not leak in.
      // A call through a chain (`a.b.m()`) names the type the chain starts at
      // and the method it ends with, and the first has no such member.
      if (e.edgeType !== 'POTENTIAL_CALL' || !e.toName.includes('.') || e.through !== undefined) continue;
      const mentions = qualifiedMentionsByFromName.get(e.fromName);
      if (mentions === undefined) qualifiedMentionsByFromName.set(e.fromName, [e.toName]);
      else mentions.push(e.toName);
    }

    const identifierRows: IdentifierRow[] = chunks.flatMap((chunk) => {
      const base = extractIdentifiers([chunk.content, ...(chunk.decorators ?? [])].join(' '));
      // Declaration self-discoverability: a method chunk's own qualified
      // name (constructor/getter/setter forms are already qualified, since
      // `symbol_name` is always `${className}.${methodName}` for chunk_type
      // 'method' — see the `chunks.push` call above).
      const ownQualified = chunk.chunk_type === 'method' && chunk.symbol_name !== null
        ? [chunk.symbol_name]
        : [];
      const mentionQualified = chunk.symbol_name !== null
        ? qualifiedMentionsByFromName.get(chunk.symbol_name) ?? []
        : [];
      const identifiers = appendQualifiedCompounds(base, [...ownQualified, ...mentionQualified]);
      // ONE row per chunk, in chunk order, even when the bag is empty. The empty
      // ones are dropped in `extractFile` AFTER `remapIdentifierRows` has used the
      // positional correspondence to re-key them (D040) — dropping them here is what
      // made the correspondence partial, and a partial correspondence cannot be
      // reconstructed from `chunk_id` alone once two chunks share one.
      return [{ chunk_id: chunk.chunk_id, identifiers }];
    });

    return { language, chunks, symbols, imports, edges, identifierRows, starReExports, partlyRead: mayHaveLooseBodies(tree) };
  }

  extractChunks(
    parsedTree: Tree,
    src: string,
    filePath: string,
    fileMtime: number,
    contextLines: number,
    chunkSplitThreshold: number,
  ): Chunk[] {
    const lines = src.split('\n');
    const lang = languageFromExt(extname(filePath));
    const topLevel = nodeChildren(parsedTree.rootNode);

    // -------------------------------------------------------------------------
    // Pass 1: build symbol-name → exported flag map.
    // `export function foo()` / `export class Foo` → name recorded as exported.
    // Bare declarations → name recorded as not-yet-exported (may be updated pass 2).
    // -------------------------------------------------------------------------
    const exportedNames = new Set<string>();
    const knownDeclNames = new Set<string>();

    for (const node of topLevel) {
      if (nodeType(node) === 'export_statement') {
        const decl = getWrappedDeclaration(node);
        if (decl !== null) {
          for (const name of declaredNames(decl)) {
            exportedNames.add(name);
            knownDeclNames.add(name);
          }
        }
      } else {
        for (const name of declaredNames(unwrapAmbient(node))) knownDeclNames.add(name);
      }
    }

    // -------------------------------------------------------------------------
    // Pass 2: update is_exported via `export { foo }` (no `from` clause).
    // -------------------------------------------------------------------------
    for (const node of topLevel) {
      if (nodeType(node) !== 'export_statement') continue;
      if (hasFromClause(node)) continue;
      if (getWrappedDeclaration(node) !== null) continue;

      const exportClause = findChildByType(node, 'export_clause');
      if (exportClause === null) continue;

      for (const child of nodeNamedChildren(exportClause)) {
        if (nodeType(child) !== 'export_specifier') continue;
        const localName = specifierName(child, 'name');
        const alias = specifierName(child, 'alias');
        // `export { foo as bar }` exports `foo` UNDER `bar`, not as `foo` — the
        // alias is emitted as its own exported chunk in pass 3, so the local
        // name is not marked exported here.
        if (alias !== undefined && alias !== localName) continue;
        if (localName !== undefined && knownDeclNames.has(localName)) {
          exportedNames.add(localName);
        }
      }
    }

    // -------------------------------------------------------------------------
    // Emit chunks
    // -------------------------------------------------------------------------
    const chunks: Chunk[] = [];
    // `declare function f(a: string): void; declare function f(a: number): void;`
    // is one function. The first signature is its symbol; a later one keeps its
    // text as a block, as an overload of a function with a body does.
    const ambientFunctions = new Set<string>();

    for (const node of topLevel) {
      const t = nodeType(node);
      if (t === 'comment' || t === 'import_statement') continue;

      let declNode: SyntaxNode = node;
      let isExported = false;

      if (t === 'export_statement') {
        const decl = getWrappedDeclaration(node);
        if (decl === null) {
          const unnamed = unnamedDefaultOf(node, topLevel, filePath);
          // Null for `export { }`, `export * from` and `export default name`: what they export has its own chunk.
          if (unnamed !== null) emitUnnamedDefault(node, unnamed, chunks, { lines, src, filePath, fileMtime, contextLines, chunkSplitThreshold, language: lang });
          continue;
        }
        declNode = decl;
        isExported = true;
      } else {
        declNode = unwrapAmbient(node);
        const name = getDeclName(declNode);
        isExported = name !== null && exportedNames.has(name);
      }

      if (isAmbientFunction(declNode)) {
        const name = getDeclName(declNode);
        if (name !== null && ambientFunctions.has(name)) declNode = node;
        else if (name !== null) ambientFunctions.add(name);
      }

      emitChunksForNode(
        declNode,
        isExported,
        chunks,
        lines,
        src,
        filePath,
        fileMtime,
        contextLines,
        chunkSplitThreshold,
        lang,
        exportedNames,
      );
    }

    // -------------------------------------------------------------------------
    // Pass 3: local re-export aliases — `export { foo as bar }` exposes foo's
    // declaration under the name `bar`. Emit a chunk for `bar` mirroring foo's
    // so it is discoverable (mast_exports / mast_search / mast_signature).
    // -------------------------------------------------------------------------
    for (const { local, alias, line } of localExportAliases(topLevel)) {
      const target = chunks.find((c) => c.symbol_name === local && c.chunk_type !== 'method');
      if (target === undefined) continue;
      chunks.push({
        ...target,
        chunk_id: sha256(`${filePath}:${line}:${alias}`),
        symbol_name: alias,
        is_exported: true,
      });
    }

    return chunks;
  }

  declarationHash(node: SyntaxNode, src: string): string {
    return declHashOf(node, src);
  }

  bodyHash(node: SyntaxNode, src: string): string {
    return bodyHashOf(node, src);
  }
}

// ---------------------------------------------------------------------------
// Chunk emission
// ---------------------------------------------------------------------------

function emitUnnamedDefault(
  statement: SyntaxNode,
  { value, name, kind }: UnnamedDefault,
  chunks: Chunk[],
  file: Pick<PushChunksOpts, 'lines' | 'filePath' | 'fileMtime' | 'contextLines' | 'chunkSplitThreshold' | 'language'> & { readonly src: string },
): void {
  const { src, ...where } = file;
  if (kind !== 'value') {
    emitChunksForNode(value, true, chunks, where.lines, src, where.filePath, where.fileMtime, where.contextLines, where.chunkSplitThreshold, where.language, new Set(), name);
    return;
  }
  pushChunks(chunks, {
    ...where,
    chunkType: 'block',
    symbolName: name,
    parentSymbol: null,
    isExported: true,
    startLine: nodeStartLine(statement),
    endLine: nodeEndLine(statement),
    declarationHash: declHashOf(statement, src),
    bodyHash: bodyHashOf(statement, src),
  });
}

function emitChunksForNode(
  node: SyntaxNode,
  isExported: boolean,
  chunks: Chunk[],
  lines: readonly string[],
  src: string,
  filePath: string,
  fileMtime: number,
  contextLines: number,
  chunkSplitThreshold: number,
  language: Language,
  /** The names the file exports, for a statement that declares several. */
  exportedNames: ReadonlySet<string> = new Set(),
  /** What a default export with no name is called. */
  defaultName: string | null = null,
): void {
  const t = nodeType(node);
  const startLine = nodeStartLine(node);
  const endLine = nodeEndLine(node);

  // An overload of a function with a body is a `function_signature` too, and
  // is a block; only the ambient one is a function.
  switch (isAmbientFunction(node) ? 'function_declaration' : t) {
    case 'function_declaration':
    case 'generator_function_declaration':
    case 'arrow_function':
    case 'function_expression':
    case 'generator_function': {
      const name = defaultName ?? node.childForFieldName('name')?.text ?? null;
      pushChunks(chunks, {
        chunkType: 'function',
        symbolName: name,
        parentSymbol: null,
        isExported,
        startLine,
        endLine,
        lines,
        filePath,
        fileMtime,
        contextLines,
        chunkSplitThreshold,
        language,
        declarationHash: declHashOf(node, src),
        bodyHash: bodyHashOf(node, src),
        params: paramsOfDeclaration(node),
      });
      break;
    }

    case 'lexical_declaration':
    case 'variable_declaration': {
      const declarators = declaratorsOf(node);
      const first = declarators[0];
      if (first === undefined) break;
      pushChunks(chunks, {
        chunkType: first.fn !== null ? 'function' : 'block',
        symbolName: first.names[0] ?? null,
        parentSymbol: null,
        isExported,
        startLine,
        endLine,
        lines,
        filePath,
        fileMtime,
        contextLines,
        chunkSplitThreshold,
        language,
        declarationHash: declHashOf(node, src),
        bodyHash: bodyHashOf(node, src),
        ...(first.fn !== null ? { params: paramsOfDeclaration(first.fn) } : {}),
      });
      // The statement's chunk has one name. Another name of it that can be
      // asked for, an export or a function, has a chunk of its own (D361).
      const isExportStatement = node.parent !== null && nodeType(node.parent) === 'export_statement';
      declarators.flatMap((declarator) => declarator.names.map((name) => ({ declarator, name }))).slice(1).forEach(({ declarator, name }) => {
        const isNameExported = isExportStatement || exportedNames.has(name);
        if (!isNameExported && declarator.fn === null) return;
        const declaratorLine = nodeStartLine(declarator.node);
        chunks.push({
          chunk_id: sha256(`${filePath}:${declaratorLine}:${name}`),
          file_path: filePath,
          start_line: declaratorLine,
          end_line: nodeEndLine(declarator.node),
          content: expandContent(lines, declaratorLine, nodeEndLine(declarator.node), contextLines),
          chunk_type: declarator.fn !== null ? 'function' : 'block',
          symbol_name: name,
          parent_symbol: null,
          is_exported: isNameExported,
          language,
          file_mtime: fileMtime,
          declaration_hash: declHashOf(declarator.node, src),
          body_hash: bodyHashOf(declarator.node, src),
          ...(declarator.fn === null ? {} : { params: paramsOfDeclaration(declarator.fn) }),
        });
      });
      break;
    }

    case 'class':
    case 'class_declaration':
    case 'abstract_class_declaration': {
      const className = defaultName ?? node.childForFieldName('name')?.text ?? null;
      const bodyNode = node.childForFieldName('body') ?? findChildByType(node, 'class_body');

      // Synthesized class_shell chunk
      const shellContent = synthesiseClassShell(node, bodyNode, src);
      const shellEvents = bodyNode === null ? [] : eventSignaturesOf(bodyNode, false);
      chunks.push({
        chunk_id: chunkId(filePath, startLine),
        file_path: filePath,
        start_line: startLine,
        end_line: endLine,
        content: shellContent,
        chunk_type: 'class_shell',
        symbol_name: className,
        parent_symbol: null,
        is_exported: isExported,
        language,
        file_mtime: fileMtime,
        declaration_hash: declHashOf(node, src),
        body_hash: bodyNode !== null ? classShellBodyHashOf(bodyNode, src) : sha256(''),
        ...classFieldsOf(bodyNode, className !== null && isMergedWithNamespace(node, className), language === 'javascript'),
        ...(shellEvents.length === 0 ? {} : { events: shellEvents }),
        decorators: decoratorNamesOf(node, bodyNode),
      });

      // Method chunks
      if (bodyNode !== null && className !== null) {
        for (const member of nodeNamedChildren(bodyNode)) {
          // The shell holds signatures only, so this is where the block's text is found.
          if (nodeType(member) === 'class_static_block') {
            pushChunks(chunks, {
              chunkType: 'block', symbolName: null, parentSymbol: className, isExported: false, startLine: nodeStartLine(member), endLine: nodeEndLine(member),
              lines, filePath, fileMtime, contextLines, chunkSplitThreshold, language, declarationHash: declHashOf(member, src), bodyHash: bodyHashOf(member, src),
            });
            continue;
          }
          if (!isMethodMember(member, bodyNode)) continue;
          const methodName = member.childForFieldName('name')?.text ?? null;
          if (methodName === null) continue;

          const isPrivate = hasPrivateModifier(member);
          const methodExported = isExported && !isPrivate;
          const mStart = nodeStartLine(member);
          const mEnd = nodeEndLine(member);
          const content = expandContent(lines, mStart, mEnd, contextLines);

          chunks.push({
            chunk_id: chunkId(filePath, mStart),
            file_path: filePath,
            start_line: mStart,
            end_line: mEnd,
            content,
            chunk_type: 'method',
            symbol_name: `${className}.${methodName}`,
            parent_symbol: className,
            is_exported: methodExported,
            language,
            file_mtime: fileMtime,
            declaration_hash: declHashOf(member, src),
            body_hash: bodyHashOf(member, src),
            ...(isStaticMember(member) ? { is_static: true as const } : {}),
            params: paramsOfDeclaration(member),
          });
        }
      }
      break;
    }

    case 'interface_declaration': {
      const name = node.childForFieldName('name')?.text ?? null;
      const interfaceBody = node.childForFieldName('body');
      pushChunks(chunks, {
        chunkType: 'interface',
        symbolName: name,
        parentSymbol: null,
        isExported,
        startLine,
        endLine,
        lines,
        filePath,
        fileMtime,
        contextLines,
        chunkSplitThreshold,
        language,
        declarationHash: declHashOf(node, src),
        bodyHash: bodyHashOf(node, src),
        classFields: classFieldsOf(interfaceBody),
        events: interfaceBody === null ? [] : eventSignaturesOf(interfaceBody, true),
        ...(interfaceBody === null ? {} : { properties: objectPropertyList(interfaceBody, () => null) }),
      });

      // Method chunks, named as a class's are. A call on a receiver typed as
      // the interface is resolved to the member of the interface (§10.3.1).
      if (name !== null) {
        for (const member of interfaceMethodsOf(node)) {
          const methodName = member.childForFieldName('name')?.text ?? '';
          const mStart = nodeStartLine(member);
          const mEnd = nodeEndLine(member);
          // No context: the lines around a member are other members, and with
          // them a search for one member's name matches its neighbours' chunks.
          const comment = member.previousNamedSibling;
          const contentStart = comment !== null && nodeType(comment) === 'comment' && nodeEndLine(comment) === mStart - 1 ? nodeStartLine(comment) : mStart;
          chunks.push({
            chunk_id: chunkId(filePath, mStart),
            file_path: filePath,
            start_line: mStart,
            end_line: mEnd,
            content: expandContent(lines, contentStart, mEnd, 0),
            chunk_type: 'method',
            symbol_name: `${name}.${methodName}`,
            parent_symbol: name,
            is_exported: isExported,
            language,
            file_mtime: fileMtime,
            declaration_hash: declHashOf(member, src),
            body_hash: bodyHashOf(member, src),
            params: paramsOfDeclaration(member),
          });
        }
      }
      break;
    }

    case 'type_alias_declaration': {
      const name = node.childForFieldName('name')?.text ?? null;
      const parts = aliasPartsOf(node);
      const declared = [...parts.members, ...(parts.isWhole ? [] : [UNLISTED_MEMBERS])].sort();
      const value = node.childForFieldName('value');
      const properties = value === null ? [] : objectPropertyList(value, () => null);
      pushChunks(chunks, {
        chunkType: 'type',
        symbolName: name,
        parentSymbol: null,
        // The members of the alias's object types stop a walk as a field does (D115).
        classFields: declared.length === 0 ? {} : { class_fields: { instance: declared, static: [] } },
        ...(properties.length === 0 ? {} : { properties }),
        isExported,
        startLine,
        endLine,
        lines,
        filePath,
        fileMtime,
        contextLines,
        chunkSplitThreshold,
        language,
        declarationHash: declHashOf(node, src),
        bodyHash: bodyHashOf(node, src),
      });
      break;
    }

    default: {
      // Skip zero-content nodes. `declare module 'x';` parses as an
      // `ambient_declaration` (the real content) PLUS a sibling
      // `empty_statement` for the trailing `;` — both fall into this default
      // branch, and `expandContent` then makes the `;` chunk byte-identical
      // to the real declaration's, colliding on chunk_id (GITNEXUS_COMPARISON.md
      // §15.3; measured: directus/app/src/shims.d.ts, 40 chunks/24 unique ids).
      // Filtering here kills the collision at its source — a disambiguator
      // alone would instead legitimize junk `;`-only chunks. The broader
      // whitespace-only check catches the same failure mode for any other
      // node type tree-sitter might emit with no real source text.
      if (t === 'empty_statement' || src.slice(node.startIndex, node.endIndex).trim() === '') {
        break;
      }

      // Everything else at top level → block (skip if we have no meaningful content)
      const name = getDeclName(node);
      pushChunks(chunks, {
        chunkType: 'block',
        symbolName: name,
        parentSymbol: null,
        isExported,
        startLine,
        endLine,
        lines,
        filePath,
        fileMtime,
        contextLines,
        chunkSplitThreshold,
        language,
      });
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Sub-chunking
// ---------------------------------------------------------------------------

interface PushChunksOpts {
  chunkType: ChunkType;
  symbolName: string | null;
  parentSymbol: string | null;
  isExported: boolean;
  startLine: number;
  endLine: number;
  lines: readonly string[];
  filePath: string;
  fileMtime: number;
  contextLines: number;
  chunkSplitThreshold: number;
  language: Language;
  declarationHash?: string;
  bodyHash?: string;
  /** The fields of the declaration, kept on the chunk its symbol is read from. */
  classFields?: { readonly class_fields?: ClassFieldNames };
  /** What a function or method writes for its parameters (R-25), on its symbol's chunk. */
  params?: readonly ParamSignature[];
  /** The `Event<X>` members a class or interface declares (R-22), on its symbol's chunk. */
  events?: readonly EventSignature[];
  /** The function-valued properties an interface or type alias declares (O), on its chunk. */
  properties?: readonly ObjectProperty[];
}

/**
 * Push one chunk — or N overlapping sub-chunks when the declaration exceeds
 * `chunkSplitThreshold` lines (§10.1 split rule). The first sub-chunk always
 * starts at the declaration header so signature extraction works from sub-chunk 0.
 */
function pushChunks(chunks: Chunk[], opts: PushChunksOpts): void {
  const { startLine, endLine, filePath, fileMtime, lines, contextLines, language } = opts;
  const lineCount = endLine - startLine + 1;

  if (lineCount <= opts.chunkSplitThreshold) {
    chunks.push({
      chunk_id: chunkId(filePath, startLine),
      file_path: filePath,
      start_line: startLine,
      end_line: endLine,
      content: expandContent(lines, startLine, endLine, contextLines),
      chunk_type: opts.chunkType,
      symbol_name: opts.symbolName,
      parent_symbol: opts.parentSymbol,
      is_exported: opts.isExported,
      language,
      file_mtime: fileMtime,
      declaration_hash: opts.declarationHash,
      body_hash: opts.bodyHash,
      ...opts.classFields,
      ...(opts.params === undefined ? {} : { params: opts.params }),
      ...(opts.events === undefined || opts.events.length === 0 ? {} : { events: opts.events }),
      ...(opts.properties === undefined || opts.properties.length === 0 ? {} : { properties: opts.properties }),
    });
    return;
  }

  // Split into overlapping sub-chunks with OVERLAP_LINES overlap.
  const OVERLAP_LINES = 10;
  const windowSize = opts.chunkSplitThreshold;
  let subStart = startLine;
  let subIndex = 0;

  while (subStart <= endLine) {
    const subEnd = Math.min(subStart + windowSize - 1, endLine);
    chunks.push({
      // Qualify sub-chunk IDs with sub-index to keep them unique.
      chunk_id: sha256(`${filePath}:${startLine}:${subIndex}`),
      file_path: filePath,
      start_line: subStart,
      end_line: subEnd,
      content: expandContent(lines, subStart, subEnd, contextLines),
      chunk_type: opts.chunkType,
      symbol_name: opts.symbolName,
      parent_symbol: opts.parentSymbol,
      is_exported: opts.isExported,
      language,
      file_mtime: fileMtime,
      declaration_hash: opts.declarationHash,
      body_hash: opts.bodyHash,
      ...(subIndex > 0 ? { continues_declaration: true as const } : { ...opts.classFields, ...(opts.params === undefined ? {} : { params: opts.params }), ...(opts.events === undefined || opts.events.length === 0 ? {} : { events: opts.events }), ...(opts.properties === undefined || opts.properties.length === 0 ? {} : { properties: opts.properties }) }),
    });

    if (subEnd >= endLine) break;
    subStart = subEnd - OVERLAP_LINES + 1;
    subIndex++;
  }
}

// ---------------------------------------------------------------------------
// Class shell synthesis
// ---------------------------------------------------------------------------

/**
 * Synthesise the class_shell content: class declaration header + member
 * signatures (TSDoc + signature line, no bodies) + closing brace.
 */
export function synthesiseClassShell(
  classNode: SyntaxNode,
  bodyNode: SyntaxNode | null,
  src: string,
): string {
  // Header: class declaration up to (not including) the opening `{`
  const header =
    bodyNode !== null
      ? src.slice(classNode.startIndex, bodyNode.startIndex).trimEnd()
      : src.slice(classNode.startIndex, classNode.endIndex);

  if (bodyNode === null) return header;

  const memberLines: string[] = [header + ' {'];

  for (const member of nodeNamedChildren(bodyNode)) {
    if (!isClassShellMember(nodeType(member))) continue;

    // Leading TSDoc/comment
    const doc = getLeadingComment(member, bodyNode, src);
    if (doc !== null) memberLines.push('  ' + doc.trim());

    // Signature without body
    memberLines.push('  ' + extractSignatureText(member, src).trim());
  }

  memberLines.push('}');
  return memberLines.join('\n');
}

// ---------------------------------------------------------------------------
// Signature / doc extraction
// ---------------------------------------------------------------------------

/**
 * Extract declaration text up to (not including) the body block.
 * For interfaces and type aliases the full node is the signature.
 */
export function extractSignatureText(node: SyntaxNode, src: string): string {
  const bodyNode = node.childForFieldName('body') ?? findChildByType(node, 'statement_block');

  if (bodyNode === null) {
    return src.slice(node.startIndex, node.endIndex);
  }

  return src.slice(node.startIndex, bodyNode.startIndex).trimEnd();
}

// ---------------------------------------------------------------------------
// Signature extraction (§10.2) — body-free declaration, params, return type
// ---------------------------------------------------------------------------

/** A symbol's declaration as the AST sees it: no body, structured params. */
export interface ExtractedSignature {
  /** Qualified `Class.method` for methods; bare name otherwise. */
  readonly name: string;
  readonly line: number;            // 1-indexed declaration start
  readonly signature: string;       // declaration text, body stripped
  readonly params: readonly ParamEntry[];
  readonly returnType: string | null;
  /**
   * The names the parameter types and the return type refer to, in the order
   * written, each once. Read off the tree, so a name is one whatever its
   * spelling, and a property key or a string in a type is not one (D149).
   */
  readonly typeNames: readonly string[];
  readonly doc: string | null;      // leading TSDoc/line comment, if any
}

/**
 * Extract a body-free signature (plus structured params and return type) for
 * every top-level symbol and class method in `tree`. Used by `mast_signature`
 * and `mast_exports` so they report the declaration, not the function body.
 */
export function extractSignatures(tree: Tree, src: string, filePath: string): ExtractedSignature[] {
  const out: ExtractedSignature[] = [];
  const root = tree.rootNode;

  for (const node of nodeChildren(root)) {
    const unnamed = unnamedDefaultOf(node, nodeChildren(root), filePath);
    const decl = topLevelDeclaration(node) ?? (unnamed === null || unnamed.kind === 'value' ? null : unnamed.value);
    if (decl === null) continue;
    // Doc precedes the `export` or `declare` wrapper when there is one.
    const docHost = node;
    // The first signature of an ambient function is the one reported (D109).
    const isAmbient = isAmbientFunction(decl);
    if (isAmbient && out.some((o) => o.name === getDeclName(decl))) continue;
    const t = isAmbient ? 'function_declaration' : nodeType(decl);

    switch (t) {
      case 'arrow_function':
        if (unnamed !== null) out.push(arrowSignatureFor(unnamed.name, decl, decl, docHost, root, src));
        break;
      case 'function_declaration':
      case 'generator_function_declaration':
      case 'function_expression':
      case 'generator_function': {
        const name = unnamed?.name ?? decl.childForFieldName('name')?.text;
        if (name !== undefined) out.push(signatureFor(name, decl, docHost, root, src));
        break;
      }
      case 'lexical_declaration':
      case 'variable_declaration': {
        declaratorsOf(decl).forEach(({ node: declarator, names: [name], fn }, index) => {
          if (name !== undefined && fn !== null) out.push(arrowSignatureFor(name, index === 0 ? decl : declarator, fn, docHost, root, src));
        });
        break;
      }
      case 'interface_declaration':
      case 'type_alias_declaration': {
        const name = decl.childForFieldName('name')?.text;
        if (name !== undefined) {
          out.push({
            name,
            line: nodeStartLine(decl),
            signature: extractSignatureText(decl, src),
            params: [],
            returnType: null,
            typeNames: [],
            doc: getLeadingComment(docHost, root, src),
          });
          // None for a type alias: it has no `method_signature` of its own.
          const docParent = decl.childForFieldName('body') ?? decl;
          for (const member of interfaceMethodsOf(decl)) {
            out.push(signatureFor(`${name}.${member.childForFieldName('name')?.text ?? ''}`, member, member, docParent, src));
          }
        }
        break;
      }
      case 'class':
      case 'class_declaration':
      case 'abstract_class_declaration': {
        const className = unnamed?.name ?? decl.childForFieldName('name')?.text;
        if (className === undefined) break;
        out.push({
          name: className,
          line: nodeStartLine(decl),
          signature: extractSignatureText(decl, src),
          params: [],
          returnType: null,
          typeNames: [],
          doc: getLeadingComment(docHost, root, src),
        });
        const body = decl.childForFieldName('body') ?? findChildByType(decl, 'class_body');
        if (body !== null) {
          for (const member of nodeNamedChildren(body)) {
            if (!isMethodMember(member, body)) continue;
            const mName = member.childForFieldName('name')?.text;
            if (mName !== undefined) out.push(signatureFor(`${className}.${mName}`, member, member, body, src));
          }
        }
        break;
      }
      default:
        break;
    }
  }

  // Local re-export aliases (`export { foo as bar }`) expose foo's signature
  // under `bar`, so mast_signature/mast_exports can look it up by export name.
  for (const { local, alias } of localExportAliases(nodeChildren(root))) {
    const base = out.find((s) => s.name === local);
    if (base !== undefined) out.push({ ...base, name: alias });
  }

  return out;
}

/** Signature info for a function/method node. */
function signatureFor(name: string, node: SyntaxNode, docHost: SyntaxNode, docParent: SyntaxNode, src: string): ExtractedSignature {
  return {
    name,
    line: nodeStartLine(node),
    signature: extractSignatureText(node, src),
    params: paramsOf(node, src),
    returnType: returnTypeOf(node, src),
    typeNames: typeNamesOf(node),
    doc: getLeadingComment(docHost, docParent, src),
  };
}

/** Signature info for an arrow-function const (`export const f = (...) => ...`). */
/**
 * A variable's value that makes the variable a function: an arrow function, a
 * function expression or a generator function expression. One predicate for
 * the chunk, the signature and the call edges, which each had their own and
 * agreed only on the arrow (D144).
 */
function isFunctionValue(value: SyntaxNode | null): boolean {
  if (value === null) return false;
  const type = nodeType(value);
  return type === 'arrow_function' || type === 'function_expression' || type === 'generator_function';
}

function arrowSignatureFor(name: string, declNode: SyntaxNode, arrow: SyntaxNode, docHost: SyntaxNode, docParent: SyntaxNode, src: string): ExtractedSignature {
  const body = arrow.childForFieldName('body');
  // Declaration text up to the arrow body, with a trailing `=>` trimmed.
  const raw = body !== null
    ? src.slice(declNode.startIndex, body.startIndex).trimEnd()
    : src.slice(declNode.startIndex, declNode.endIndex);
  return {
    name,
    line: nodeStartLine(declNode),
    signature: raw.replace(/=>\s*$/, '').trimEnd(),
    params: paramsOf(arrow, src),
    returnType: returnTypeOf(arrow, src),
    typeNames: typeNamesOf(arrow),
    doc: getLeadingComment(docHost, docParent, src),
  };
}

/** Structured parameters from a node's `formal_parameters`. */
function paramsOf(node: SyntaxNode, src: string): ParamEntry[] {
  const fp = node.childForFieldName('parameters') ?? findChildByType(node, 'formal_parameters');
  if (fp === null) return [];
  const params: ParamEntry[] = [];
  for (const p of nodeNamedChildren(fp)) {
    const pt = nodeType(p);
    if (pt !== 'required_parameter' && pt !== 'optional_parameter') continue;
    const nameNode = p.childForFieldName('pattern') ?? findChildByType(p, 'identifier');
    const name = nameNode !== null ? src.slice(nameNode.startIndex, nameNode.endIndex) : '';
    params.push({ name, type: typeAnnotationText(p, src) ?? '' });
  }
  return params;
}

/**
 * The type names in a function's parameter annotations and return type. A
 * `type_identifier` is a reference to a type, unless a type parameter around
 * it has the name; the name after `typeof` is a
 * value, kept because a class is both; the first name of `a.b.C` is kept
 * because an enum or a namespace is found by it.
 */
function typeNamesOf(node: SyntaxNode): string[] {
  const names = new Set<string>();
  const collect = (within: SyntaxNode): void => {
    const type = nodeType(within);
    if (type === 'type_identifier') {
      // A type parameter is no declaration of the file's, whatever shares its name (D173).
      if (typeParameterAround(within, within.text) === null) names.add(within.text);
    } else if (type === 'nested_type_identifier') {
      // `Color.Red`: the first name is the enum or namespace the file imports
      // or declares, and the last is collected as a `type_identifier` below.
      let first = within.childForFieldName('module');
      while (first !== null && nodeType(first) === 'nested_identifier') first = first.childForFieldName('object');
      if (first !== null && nodeType(first) === 'identifier') names.add(first.text);
    } else if (type === 'type_query') {
      // `typeof a.b.c` is asked about `a`.
      let queried = nodeNamedChildren(within)[0] ?? null;
      while (queried !== null && nodeType(queried) === 'member_expression') queried = queried.childForFieldName('object');
      if (queried !== null && nodeType(queried) === 'identifier') names.add(queried.text);
    }
    for (const child of nodeNamedChildren(within)) collect(child);
  };
  const parameters = node.childForFieldName('parameters') ?? findChildByType(node, 'formal_parameters');
  for (const parameter of parameters === null ? [] : nodeNamedChildren(parameters)) {
    const annotation = findChildByType(parameter, 'type_annotation');
    if (annotation !== null) collect(annotation);
  }
  const returnType = node.childForFieldName('return_type');
  if (returnType !== null) collect(returnType);
  return [...names];
}

/** Return-type text from a node's `return_type` annotation, or null. */
function returnTypeOf(node: SyntaxNode, src: string): string | null {
  const rt = node.childForFieldName('return_type');
  if (rt === null) return null;
  const typeNode = nodeNamedChildren(rt)[0];
  return typeNode !== undefined ? src.slice(typeNode.startIndex, typeNode.endIndex) : null;
}

/** Full type text from a node's `type_annotation` child (e.g. `Promise<void>`). */
function typeAnnotationText(node: SyntaxNode, src: string): string | null {
  const ann = findChildByType(node, 'type_annotation');
  if (ann === null) return null;
  const typeNode = nodeNamedChildren(ann)[0];
  return typeNode !== undefined ? src.slice(typeNode.startIndex, typeNode.endIndex) : null;
}

// ---------------------------------------------------------------------------
// Stability hashes (§7.1) — computed from the AST, never from raw chunk text
// ---------------------------------------------------------------------------

/** sha256 of a declaration's signature (everything up to, not including, its body). */
function declHashOf(node: SyntaxNode, src: string): string {
  return sha256(extractSignatureText(node, src));
}

/** sha256 of a declaration's body block; empty-body hash when there is none. */
function bodyHashOf(node: SyntaxNode, src: string): string {
  const bodyNode = node.childForFieldName('body') ?? findChildByType(node, 'statement_block');
  if (bodyNode === null) return sha256('');
  return sha256(src.slice(bodyNode.startIndex, bodyNode.endIndex));
}

/**
 * Body hash for a `class_shell`: sha256 of the sorted member signatures (each
 * with its leading doc), with NO method bodies (§10.1). This makes the shell
 * re-embed when a method is renamed/added/removed but stay stable when only a
 * method body changes — that change is captured by the method chunk's own hash.
 */
/**
 * Whether a child of a class body is a method with a symbol of its own: one
 * with a body, an abstract one, or one written with no body (`m?(): T;`, or
 * any method of a `declare class`). A bodiless method beside an implementation
 * of the same name is an overload of it and is not a member (D107).
 */
/** Whether a class member is declared `static`. */
function isStaticMember(member: SyntaxNode): boolean {
  return nodeChildren(member).some((child) => nodeType(child) === 'static');
}

function isMethodMember(member: SyntaxNode, classBody: SyntaxNode): boolean {
  const type = nodeType(member);
  if (type === 'method_definition' || type === 'abstract_method_signature') return true;
  if (type !== 'method_signature') return false;
  const name = member.childForFieldName('name')?.text;
  return !nodeNamedChildren(classBody).some(
    (other) => nodeType(other) === 'method_definition' && other.childForFieldName('name')?.text === name,
  );
}

/**
 * The methods of an interface that are symbols: each `method_signature` of its
 * body, once however many overloads it is written as.
 *
 * Not one that a class of the interface's name declares in the same file, nor
 * one an earlier declaration of the interface has. They are one merged
 * declaration, and two rows of one name in one file cannot be told apart by a
 * caller's record; where there is a class, its method is the code a call runs.
 * A property with a function type is a field, as it is in a class (D115).
 */
function interfaceMethodsOf(interfaceNode: SyntaxNode): SyntaxNode[] {
  const body = interfaceNode.childForFieldName('body');
  const name = interfaceNode.childForFieldName('name')?.text ?? null;
  if (body === null || name === null) return [];
  const taken = methodNamesDeclaredElsewhere(interfaceNode, name);
  const methods: SyntaxNode[] = [];
  for (const member of nodeNamedChildren(body)) {
    const methodName = interfaceMethodName(member);
    if (methodName === null || taken.has(methodName)) continue;
    taken.add(methodName);
    methods.push(member);
  }
  return methods;
}

/** The name of an interface member that is a method, or null for any other member. */
function interfaceMethodName(member: SyntaxNode): string | null {
  return nodeType(member) === 'method_signature' ? member.childForFieldName('name')?.text ?? null : null;
}

/**
 * The method names that the top-level class called `name`, and the top-level
 * interfaces of that name written before `interfaceNode`, declare in its file.
 */
function methodNamesDeclaredElsewhere(interfaceNode: SyntaxNode, name: string): Set<string> {
  let root = interfaceNode;
  while (root.parent !== null) root = root.parent;
  const names = new Set<string>();
  let isBefore = true;
  for (const topLevel of nodeNamedChildren(root)) {
    const decl = topLevelDeclaration(topLevel);
    if (decl === null) continue;
    if (decl.startIndex === interfaceNode.startIndex) isBefore = false;
    if (decl.childForFieldName('name')?.text !== name) continue;
    const type = nodeType(decl);
    const body = decl.childForFieldName('body') ?? findChildByType(decl, 'class_body');
    if (body === null) continue;
    for (const member of nodeNamedChildren(body)) {
      const memberName = type === 'class_declaration' || type === 'abstract_class_declaration'
        ? (isMethodMember(member, body) ? member.childForFieldName('name')?.text ?? null : null)
        : type === 'interface_declaration' && isBefore ? interfaceMethodName(member) : null;
      if (memberName !== null) names.add(memberName);
    }
  }
  return names;
}

/**
 * Class-body members whose signatures make up the `class_shell` outline (§10.1).
 * Shared by `synthesiseClassShell` (the outline text) and `classShellBodyHashOf`
 * (its body hash) so the two cannot disagree on what counts as a member.
 * `property_signature` covers ambient/`declare` class fields; `readonly_type`
 * (a type-level node, not a member) is intentionally excluded.
 */
function isClassShellMember(memberType: string): boolean {
  return (
    memberType === 'method_definition' ||
    memberType === 'abstract_method_signature' ||
    memberType === 'method_signature' ||
    memberType === 'public_field_definition' ||
    memberType === 'property_signature'
  );
}

/** A constructor parameter is a property of the class when it carries one of these. */
const PARAMETER_PROPERTY_MARKS: ReadonlySet<string> = new Set(['accessibility_modifier', 'override_modifier', 'readonly']);

/**
 * The name a field is declared under: `a` for `a`, `'a'` and `['a']`, which
 * are one member (D179). `UNNAMED_MEMBERS` for a computed name that is not a
 * string written out, and null for `[Symbol.x]`, which is no member a name
 * after a dot reads.
 */
function fieldNameOf(name: SyntaxNode | null): string | null {
  if (name === null) return null;
  const t = nodeType(name);
  if (t === 'string') return name.text.slice(1, -1);
  if (t !== 'computed_property_name') return name.text;
  const inner = nodeNamedChildren(name)[0] ?? null;
  if (inner === null) return UNNAMED_MEMBERS;
  if (nodeType(inner) === 'string') return inner.text.slice(1, -1);
  if (nodeType(inner) === 'member_expression' && inner.childForFieldName('object')?.text === 'Symbol') return null;
  // `Symbol('x')` and `Symbol.for('x')` evaluate to a symbol, which no string method name can equal, so
  // like `Symbol.x` they are no member a name after a dot reads (D218). An identifier is left unnamed:
  // it may hold a string, and the extractor cannot tell.
  if (nodeType(inner) === 'call_expression') {
    const callee = inner.childForFieldName('function');
    if (callee !== null && (callee.text === 'Symbol' || callee.text === 'Symbol.for')) return null;
  }
  return UNNAMED_MEMBERS;
}

/** The names a class body assigns as `this.name = …`, at any depth. */
function assignedOnThis(bodyNode: SyntaxNode): string[] {
  const names: string[] = [];
  const visit = (node: SyntaxNode): void => {
    if (nodeType(node) === 'assignment_expression') {
      const left = node.childForFieldName('left');
      if (left !== null && nodeType(left) === 'member_expression' && left.childForFieldName('object')?.text === 'this') {
        const property = left.childForFieldName('property');
        if (property !== null && nodeType(property) === 'property_identifier') names.push(property.text);
      }
    }
    for (const child of nodeNamedChildren(node)) visit(child);
  };
  visit(bodyNode);
  return names;
}

/** Whether the file declares, at its top level, a namespace with the name of the class `node` declares. */
function isMergedWithNamespace(node: SyntaxNode, className: string): boolean {
  let root = node;
  while (root.parent !== null) root = root.parent;
  const isTheNamespace = (statement: SyntaxNode): boolean => {
    const t = nodeType(statement);
    if (t === 'internal_module' || t === 'module') return statement.childForFieldName('name')?.text === className;
    const inner = t === 'export_statement' ? statement.childForFieldName('declaration') : t === 'expression_statement' || t === 'ambient_declaration' ? nodeNamedChildren(statement)[0] ?? null : null;
    return inner !== null && isTheNamespace(inner);
  };
  return nodeNamedChildren(root).some(isTheNamespace);
}

/** The node types of a method in a class or interface body, with or without a body of its own. */
const METHOD_MEMBER_TYPES = new Set(['method_definition', 'method_signature', 'abstract_method_signature']);

/** Whether a member is a method whose name is quoted or computed (`'a'() {}`, `[k]() {}`). */
function isUnderAnotherSpelling(member: SyntaxNode): boolean {
  if (!METHOD_MEMBER_TYPES.has(nodeType(member))) return false;
  const name = member.childForFieldName('name');
  return name !== null && (nodeType(name) === 'string' || nodeType(name) === 'computed_property_name');
}

/**
 * Whether the file declares, at its top level, one class or interface of the
 * name and no more. Two of a name are one type to the compiler, and a method
 * may be declared in each.
 */
function isDeclaredOnce(node: SyntaxNode, name: string): boolean {
  let root = node;
  while (root.parent !== null) root = root.parent;
  const declares = (statement: SyntaxNode): boolean => {
    const t = nodeType(statement);
    if (t === 'class_declaration' || t === 'abstract_class_declaration' || t === 'interface_declaration') return statement.childForFieldName('name')?.text === name;
    const inner = t === 'export_statement' ? statement.childForFieldName('declaration') : t === 'ambient_declaration' ? nodeNamedChildren(statement)[0] ?? null : null;
    return inner !== null && declares(inner);
  };
  return nodeNamedChildren(root).filter(declares).length <= 1;
}

/**
 * The fields of a class body as `{ class_fields }`, or `{}` when it has none
 * (D115). A field written `static` is a member of the class itself, and so is
 * what a namespace of the class's name exports, which nobody lists (D180).
 * In JavaScript a name assigned as `this.a = …` in the body is a field too:
 * that is how a class there declares one (D181).
 */
function classFieldsOf(bodyNode: SyntaxNode | null, hasNamespace = false, isJavaScript = false): { readonly class_fields?: ClassFieldNames } {
  if (bodyNode === null) return {};
  const instance = new Set<string>(isJavaScript ? assignedOnThis(bodyNode) : []);
  const statics = new Set<string>(hasNamespace ? [UNNAMED_MEMBERS] : []);
  const optional = new Set<string>();
  for (const member of nodeNamedChildren(bodyNode)) {
    const mt = nodeType(member);
    if (mt === 'public_field_definition' || mt === 'property_signature') {
      const name = fieldNameOf(member.childForFieldName('name'));
      if (name === null) continue;
      (isStaticMember(member) ? statics : instance).add(name);
      if (!isStaticMember(member) && nodeChildren(member).some((child) => nodeType(child) === '?')) optional.add(name);
    } else if (isUnderAnotherSpelling(member)) {
      // A method under a quoted or a computed name has no row a walk finds by
      // the name. Listed here it ends the walk as a field of the name does,
      // where it would go on to a parent's method (D183).
      const name = fieldNameOf(member.childForFieldName('name'));
      if (name !== null) (isStaticMember(member) ? statics : instance).add(name);
      if (name !== null && !isStaticMember(member) && nodeChildren(member).some((child) => nodeType(child) === '?')) optional.add(name);
    } else if (mt === 'method_definition' && member.childForFieldName('name')?.text === 'constructor') {
      for (const param of nodeNamedChildren(member.childForFieldName('parameters') ?? member)) {
        const pt = nodeType(param);
        if (pt !== 'required_parameter' && pt !== 'optional_parameter') continue;
        if (!nodeChildren(param).some((child) => PARAMETER_PROPERTY_MARKS.has(nodeType(child)))) continue;
        const name = findChildByType(param, 'identifier')?.text;
        if (name !== undefined) instance.add(name);
        if (name !== undefined && pt === 'optional_parameter') optional.add(name);
      }
    }
  }
  if (instance.size === 0 && statics.size === 0) return {};
  return { class_fields: { instance: [...instance].sort(), static: [...statics].sort(), ...(optional.size === 0 ? {} : { optional: [...optional].sort() }) } };
}

function classShellBodyHashOf(bodyNode: SyntaxNode, src: string): string {
  const sigs: string[] = [];
  for (const member of nodeNamedChildren(bodyNode)) {
    if (!isClassShellMember(nodeType(member))) continue;
    const doc = getLeadingComment(member, bodyNode, src) ?? '';
    sigs.push((doc + '\n' + extractSignatureText(member, src)).trim());
  }
  sigs.sort();
  return sha256(sigs.join('\n'));
}

/**
 * Find the immediately preceding TSDoc or line comment for a node.
 * Returns the comment text, or null if none found.
 */
function getLeadingComment(node: SyntaxNode, parentNode: SyntaxNode, src: string): string | null {
  const siblings = nodeChildren(parentNode);
  const nodeStart = node.startIndex;

  // Walk backwards from the node's position to find an adjacent comment.
  let precedingComment: SyntaxNode | null = null;
  for (const sibling of siblings) {
    if (sibling.endIndex > nodeStart) break;
    if (nodeType(sibling) === 'comment') {
      precedingComment = sibling;
    } else {
      // Reset if a non-comment node appears between the comment and our node.
      precedingComment = null;
    }
  }

  if (precedingComment === null) return null;
  return src.slice(precedingComment.startIndex, precedingComment.endIndex);
}

// ---------------------------------------------------------------------------
// Node helpers
// ---------------------------------------------------------------------------

function nodeType(node: SyntaxNode): string {
  return node.type;
}

function nodeStartLine(node: SyntaxNode): number {
  return node.startLine;
}

function nodeEndLine(node: SyntaxNode): number {
  return node.endLine;
}

function nodeChildren(node: SyntaxNode): readonly SyntaxNode[] {
  return node.children;
}

function nodeNamedChildren(node: SyntaxNode): readonly SyntaxNode[] {
  return node.namedChildren;
}

function findChildByType(node: SyntaxNode, type: string): SyntaxNode | null {
  for (const child of nodeChildren(node)) {
    if (nodeType(child) === type) return child;
  }
  return null;
}

/**
 * Return the wrapped declaration node for `export function foo(){}` style.
 * Returns null for `export { foo }` and `export * from '...'` forms.
 */
function getWrappedDeclaration(exportStmtNode: SyntaxNode): SyntaxNode | null {
  const fieldDecl = exportStmtNode.childForFieldName('declaration');
  if (fieldDecl !== null) return unwrapAmbient(fieldDecl);

  // Fallback: look for a named child that is a declaration-type node
  for (const child of nodeNamedChildren(exportStmtNode)) {
    const t = nodeType(child);
    if (
      t === 'function_declaration' ||
      t === 'generator_function_declaration' ||
      t === 'class_declaration' ||
      t === 'abstract_class_declaration' ||
      t === 'interface_declaration' ||
      t === 'type_alias_declaration' ||
      t === 'lexical_declaration' ||
      t === 'variable_declaration' ||
      t === 'enum_declaration'
    ) {
      return child;
    }
  }
  return null;
}

/**
 * What `declare` can stand in front of and still be the declaration it would
 * be without it. A `declare module`, `declare global` or `declare namespace`
 * block is not here: what it holds is not declared at the top of this file.
 */
const AMBIENT_DECLARATION_TYPES: ReadonlySet<string> = new Set([
  'class_declaration',
  'abstract_class_declaration',
  'interface_declaration',
  'type_alias_declaration',
  'function_signature',
  'lexical_declaration',
  'variable_declaration',
  'enum_declaration',
]);

/**
 * The declaration inside `declare <declaration>`, and any other node as it is.
 * The parser wraps the former in an `ambient_declaration`, which no reader of
 * declarations knows (D109).
 */
function unwrapAmbient(node: SyntaxNode): SyntaxNode {
  if (nodeType(node) !== 'ambient_declaration') return node;
  const inner = nodeNamedChildren(node)[0];
  return inner !== undefined && AMBIENT_DECLARATION_TYPES.has(nodeType(inner)) ? inner : node;
}

/**
 * The name of the declaration a file exports as its default: the one written
 * after `export default`, the identifier in `export default name;`, or what an
 * unnamed function or class is called. Null when the file has no default
 * export, or exports another expression. `export { name as default }` is a local alias and is not
 * read here.
 */
function defaultExportName(topLevel: readonly SyntaxNode[], filePath: string): string | null {
  for (const node of topLevel) {
    if (nodeType(node) !== 'export_statement') continue;
    if (!nodeChildren(node).some((child) => nodeType(child) === 'default')) continue;
    const declared = getWrappedDeclaration(node)?.childForFieldName('name')?.text;
    if (declared !== undefined) return declared;
    const value = node.childForFieldName('value');
    if (value !== null && nodeType(value) === 'identifier') return value.text;
    const unnamed = unnamedDefaultOf(node, topLevel, filePath);
    return unnamed === null || unnamed.kind === 'value' ? null : unnamed.name;
  }
  return null;
}

/** A default export that has no name of its own (D360). */
interface UnnamedDefault {
  /** The function, class or value, out of any brackets around it. */
  readonly value: SyntaxNode;
  readonly name: string;
  /** A function and a class have a symbol. Any other value is a block, as a constant is. */
  readonly kind: 'function' | 'class' | 'value';
}

/**
 * What `statement` exports as the default under no name: a function or class
 * written without one, or a value that is no name of the file
 * (`defineConfig({…})`, `export = {…}`). It is called after the file.
 *
 * It is called `default` where the file's name would be taken for something
 * else: a name the file declares or imports, or, with a dot in it
 * (`cat.service`), the member of a class. No declaration can be called that.
 */
function unnamedDefaultOf(statement: SyntaxNode, topLevel: readonly SyntaxNode[], filePath: string): UnnamedDefault | null {
  if (nodeType(statement) !== 'export_statement' || getWrappedDeclaration(statement) !== null) return null;
  if (!nodeChildren(statement).some((child) => nodeType(child) === 'default' || nodeType(child) === '=')) return null;
  let value = nodeNamedChildren(statement).find((child) => nodeType(child) !== 'comment' && nodeType(child) !== 'decorator');
  while (value !== undefined && nodeType(value) === 'parenthesized_expression') {
    value = nodeNamedChildren(value).find((child) => nodeType(child) !== 'comment');
  }
  if (value === undefined || nodeType(value) === 'identifier') return null;
  const fileName = basename(filePath, extname(filePath));
  const isTaken = fileName.includes('.') || namesInFileScope(topLevel).has(fileName);
  const kind = isFunctionValue(value) ? 'function' : nodeType(value) === 'class' ? 'class' : 'value';
  return { value, name: isTaken ? 'default' : fileName, kind };
}

/** Every name declared or imported at the top of a file. */
function namesInFileScope(topLevel: readonly SyntaxNode[]): ReadonlySet<string> {
  const names = new Set([...namedImportBindings(topLevel).keys(), ...namespaceImportModules(topLevel).keys()]);
  for (const node of topLevel) {
    const declaration = topLevelDeclaration(node);
    if (declaration === null) continue;
    for (const name of declaredNames(declaration)) names.add(name);
  }
  return names;
}

/** The names a declaration declares: several for `const a = 1, { b, c: d } = x`, and one or none for any other. */
function declaredNames(declaration: SyntaxNode): readonly string[] {
  if (isVariableDeclaration(declaration)) return declaratorsOf(declaration).flatMap(({ names }) => names);
  const name = getDeclName(declaration);
  return name === null ? [] : [name];
}

function isVariableDeclaration(node: SyntaxNode): boolean {
  return nodeType(node) === 'lexical_declaration' || nodeType(node) === 'variable_declaration';
}

interface Declarator {
  readonly node: SyntaxNode;
  readonly names: readonly string[];
  /** The function the declarator's one name is, when its value is one. */
  readonly fn: SyntaxNode | null;
}

function declaratorsOf(declaration: SyntaxNode): readonly Declarator[] {
  return nodeNamedChildren(declaration)
    .filter((child) => nodeType(child) === 'variable_declarator')
    .map((node) => {
      const target = node.childForFieldName('name');
      const value = node.childForFieldName('value');
      const isOneName = target !== null && nodeType(target) === 'identifier';
      return { node, names: target === null ? [] : namesBoundBy(target), fn: isOneName && isFunctionValue(value) ? value : null };
    });
}

/** The declaration a top-level node holds, under `export`, `declare`, both or neither. */
function topLevelDeclaration(node: SyntaxNode): SyntaxNode | null {
  return nodeType(node) === 'export_statement' ? getWrappedDeclaration(node) : unwrapAmbient(node);
}

/**
 * `declare function f(): T;`. It has no body and is the whole function. The
 * same node without `declare` is an overload of a function that has a body,
 * and that function is the symbol.
 */
function isAmbientFunction(node: SyntaxNode): boolean {
  return nodeType(node) === 'function_signature' && node.parent !== null && nodeType(node.parent) === 'ambient_declaration';
}

/**
 * Local re-export aliases: `export { foo as bar }` (no `from` clause) pairs
 * each local name with the exported alias. Used to expose the aliased
 * declaration under its export name in both chunks and signatures.
 */
function localExportAliases(
  topLevel: readonly SyntaxNode[],
): { local: string; alias: string; line: number }[] {
  const aliases: { local: string; alias: string; line: number }[] = [];
  for (const node of topLevel) {
    if (nodeType(node) !== 'export_statement') continue;
    if (hasFromClause(node)) continue;
    if (getWrappedDeclaration(node) !== null) continue;
    const clause = findChildByType(node, 'export_clause');
    if (clause === null) continue;
    for (const spec of nodeNamedChildren(clause)) {
      if (nodeType(spec) !== 'export_specifier') continue;
      const local = specifierName(spec, 'name');
      const alias = specifierName(spec, 'alias');
      if (local !== undefined && alias !== undefined && alias !== local) {
        aliases.push({ local, alias, line: nodeStartLine(spec) });
      }
    }
  }
  return aliases;
}

/**
 * Return true if the export_statement has a `from` clause (re-exporting from another module).
 */
function hasFromClause(node: SyntaxNode): boolean {
  for (const child of nodeChildren(node)) {
    if (nodeType(child) === 'string') return true; // `from './module'` has a string child
  }
  return false;
}

/** A named import: what the local name is in its module, and the module's specifier. */
interface ImportBinding {
  readonly exported: string;
  readonly module: string;
  /**
   * Written `import type { X }` or `import { type X }`. It binds the type
   * meaning of the name and not its value: the file may declare a value of the
   * same name beside it, which is what a use as a value reaches (D178).
   */
  readonly typeOnly?: true;
}

/**
 * The local name of a default import (`X` of `import X from` and of
 * `import X, { a } from`), which binds the name `default` of the module (D130).
 */
function defaultImportName(importClause: SyntaxNode): string | undefined {
  return nodeNamedChildren(importClause).find((child) => nodeType(child) === 'identifier')?.text;
}

/**
 * The file's imports of a name by local name: `Y` of `import { X as Y }`, and
 * `X` of `import X from`, which is `default` under a name. The first import of
 * a local name wins, as the call scope's seeding does.
 */
/**
 * The name in the `name` or `alias` field of an import or export specifier.
 * Either may be written as a string (`import { "a b" as c }`), and the name is
 * then what is between the quotes, however it is quoted (D139).
 */
function specifierName(specifier: SyntaxNode, field: 'name' | 'alias'): string | undefined {
  const node = specifier.childForFieldName(field);
  if (node === null) return undefined;
  return nodeType(node) === 'string' ? node.text.slice(1, -1) : node.text;
}

function namedImportBindings(topLevel: readonly SyntaxNode[]): Map<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>();
  for (const node of topLevel) {
    if (nodeType(node) !== 'import_statement') continue;
    const importClause = findChildByType(node, 'import_clause');
    const namedImports = importClause !== null ? findChildByType(importClause, 'named_imports') : null;
    const moduleNode = findChildByType(node, 'string');
    if (moduleNode === null) continue;
    const defaultLocal = importClause === null ? undefined : defaultImportName(importClause);
    const statementIsTypeOnly = nodeChildren(node).some((child) => nodeType(child) === 'type');
    if (defaultLocal !== undefined && !bindings.has(defaultLocal)) {
      bindings.set(defaultLocal, { exported: 'default', module: moduleNode.text.slice(1, -1), ...(statementIsTypeOnly ? { typeOnly: true } : {}) });
    }
    if (namedImports === null) continue;
    for (const spec of nodeNamedChildren(namedImports)) {
      if (nodeType(spec) !== 'import_specifier') continue;
      const exported = specifierName(spec, 'name');
      if (exported === undefined) continue;
      const local = specifierName(spec, 'alias') ?? exported;
      const typeOnly = statementIsTypeOnly || nodeChildren(spec).some((child) => nodeType(child) === 'type');
      if (!bindings.has(local)) bindings.set(local, { exported, module: moduleNode.text.slice(1, -1), ...(typeOnly ? { typeOnly: true } : {}) });
    }
  }
  return bindings;
}

/**
 * The file's namespace imports by local name: `ns` of `import * as ns from
 * './x'` and of `import d, * as ns from './x'`, with the specifier as written.
 * The first import of a local name wins, as for a named import.
 */
function namespaceImportModules(topLevel: readonly SyntaxNode[]): Map<string, string> {
  const modules = new Map<string, string>();
  for (const node of topLevel) {
    if (nodeType(node) !== 'import_statement') continue;
    const importClause = findChildByType(node, 'import_clause');
    const namespaceImport = importClause === null ? null : findChildByType(importClause, 'namespace_import');
    const local = namespaceImport === null ? undefined : findChildByType(namespaceImport, 'identifier')?.text;
    const moduleNode = findChildByType(node, 'string');
    if (local === undefined || moduleNode === null) continue;
    if (!modules.has(local)) modules.set(local, moduleNode.text.slice(1, -1));
  }
  return modules;
}

export interface NamedReExport {
  /** Name the barrel exposes (`bar` in `export { foo as bar } from './x'`). */
  readonly exportedName: string;
  /** Name in the source module (`foo` above); equals exportedName when unaliased. */
  readonly sourceName: string;
  readonly line: number;
  /** The `from` clause's module specifier (`'./x'` above) — resolved to a real
   *  file by the caller (`extract()`, which has the import resolver in scope),
   *  since this pure function has no filesystem access. Carries the file
   *  evidence a same-named RE_EXPORTS edge needs to resolve correctly. */
  readonly module: string;
}

export interface StarReExport {
  readonly module: string;
  readonly line: number;
}

/**
 * Extract `from`-clause re-exports from a file's top level (§10.1).
 *
 * - `export { Foo, Bar as Baz } from './x'` → named records (one per specifier).
 * - `export * from './x'` → star record; stars carry no per-symbol names, so
 *   they map to `re_export_files` rows rather than symbols/edges.
 * - `export * as ns from './x'` → nothing. It exports the one name `ns`, a
 *   namespace, and mast has no symbol for a namespace (D096).
 *
 * - `import { Foo as F } from './x'; export { F as Baz };` → a named record, as
 *   if written `export { Foo as Baz } from './x'`. Only named imports: a
 *   default or namespace import that is then exported is not followed.
 *
 * An alias of a declaration of the file itself (`export { foo as bar }`) is NOT
 * a re-export — it is handled by `localExportAliases`.
 */
export function extractReExports(parsedTree: Tree): { named: NamedReExport[]; stars: StarReExport[] } {
  const named: NamedReExport[] = [];
  const stars: StarReExport[] = [];
  const topLevel = nodeChildren(parsedTree.rootNode);
  const imported = namedImportBindings(topLevel);

  for (const node of topLevel) {
    if (nodeType(node) !== 'export_statement') continue;
    if (!hasFromClause(node)) {
      // `import { Foo } from './x'; export { Foo };` re-exports as surely as the
      // `from` form does, and a chain through this file has to find it (D108).
      const clause = getWrappedDeclaration(node) === null ? findChildByType(node, 'export_clause') : null;
      for (const spec of clause === null ? [] : nodeNamedChildren(clause)) {
        if (nodeType(spec) !== 'export_specifier') continue;
        const local = specifierName(spec, 'name');
        const binding = local === undefined ? undefined : imported.get(local);
        if (local === undefined || binding === undefined) continue;
        named.push({
          exportedName: specifierName(spec, 'alias') ?? local,
          sourceName: binding.exported,
          line: nodeStartLine(spec),
          module: binding.module,
        });
      }
      continue;
    }

    const moduleNode = findChildByType(node, 'string');
    if (moduleNode === null) continue;
    const module = moduleNode.text.slice(1, -1);

    const clause = findChildByType(node, 'export_clause');
    if (clause === null) {
      // `export * as ns from` exports `ns` and none of the names behind it, so a
      // star record would put those names where TypeScript has none (D096).
      if (findChildByType(node, 'namespace_export') !== null) continue;
      stars.push({ module, line: nodeStartLine(node) });
      continue;
    }

    for (const spec of nodeNamedChildren(clause)) {
      if (nodeType(spec) !== 'export_specifier') continue;
      const sourceName = specifierName(spec, 'name');
      if (sourceName === undefined) continue;
      const alias = specifierName(spec, 'alias');
      named.push({
        exportedName: alias ?? sourceName,
        sourceName,
        line: nodeStartLine(spec),
        module,
      });
    }
  }

  return { named, stars };
}

/**
 * Get the primary declared name from a declaration node, or null.
 */
function getDeclName(node: SyntaxNode): string | null {
  const t = nodeType(node);

  if (
    t === 'function_declaration' ||
    t === 'generator_function_declaration' ||
    t === 'class_declaration' ||
    t === 'abstract_class_declaration' ||
    t === 'interface_declaration' ||
    t === 'type_alias_declaration' ||
    t === 'enum_declaration' ||
    isAmbientFunction(node)
  ) {
    return node.childForFieldName('name')?.text ?? null;
  }

  if (isVariableDeclaration(node)) return declaratorsOf(node)[0]?.names[0] ?? null;

  return null;
}

/**
 * Return true if the class member has a `private` accessibility modifier.
 */
function hasPrivateModifier(memberNode: SyntaxNode): boolean {
  for (const child of nodeChildren(memberNode)) {
    const t = nodeType(child);
    if (t === 'accessibility_modifier') {
      return child.text === 'private';
    }
    // TypeScript grammar uses '#' for private fields (ESNext private syntax)
    if (t === 'private_field_definition') return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Public helpers (re-exported from Stage 1 scaffold, now implemented)
// ---------------------------------------------------------------------------

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function chunkId(filePath: string, startLine: number): string {
  return sha256(`${filePath}:${startLine}`);
}

/** Determine language from extension. */
export function languageFromExt(ext: string): Language {
  // A module file is JavaScript: `checkJs` semantics apply to it as they do to a
  // `.js` one, and the rules that depend on that (a JSDoc cast, a member a
  // `this.name = …` declares) were being skipped for it (D181).
  return ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs' ? 'javascript' : 'typescript';
}

/**
 * Expand chunk content by `contextLines` around `[startLine, endLine]`.
 * Returns the expanded content slice; `startLine`/`endLine` in the chunk
 * record always reflect AST boundaries, not the expanded region.
 */
export function expandContent(
  lines: readonly string[],
  startLine: number, // 1-indexed
  endLine: number,   // 1-indexed, inclusive
  contextLines: number,
): string {
  const expandedStart = Math.max(1, startLine - contextLines);
  const expandedEnd = Math.min(lines.length, endLine + contextLines);
  return lines.slice(expandedStart - 1, expandedEnd).join('\n');
}

// ---------------------------------------------------------------------------
// Graph data extraction (symbols, imports, identifiers)
// ---------------------------------------------------------------------------

/**
 * Derive `SymbolRecord` entries from an already-extracted chunk list.
 * Skips anonymous chunks (`symbol_name === null`), raw `block` chunks, and the
 * later sub-chunks of a split declaration: a declaration is one symbol however
 * many chunks it was cut into, and its line is the declaration's line (D097).
 */
export function symbolsFromChunks(chunks: readonly Chunk[]): SymbolRecord[] {
  const records: SymbolRecord[] = [];
  for (const c of chunks) {
    if (c.symbol_name === null || c.chunk_type === 'block') continue;
    if (c.continues_declaration === true) continue;
    records.push({
      name: c.symbol_name,
      kind: chunkTypeToKind(c.chunk_type),
      line: c.start_line,
      isExported: c.is_exported,
      // AST-derived hashes attached during extraction (§7.1). Null only if a
      // symbol chunk somehow lacked them (defensive; should not happen).
      declarationHash: c.declaration_hash ?? null,
      bodyHash: c.body_hash ?? null,
      ...(c.is_static === true ? { isStatic: true as const } : {}),
      ...fieldsOfChunk(c),
    });
  }
  return records;
}

/**
 * A symbol row's `fields`: a class's member names and a declaration's
 * parameters, in one column (D115, R-25). Absent when it has neither.
 */
function fieldsOfChunk(c: Chunk): { readonly fields?: SymbolFields } {
  const fields: SymbolFields = {
    ...c.class_fields,
    ...(c.params === undefined || c.params.length === 0 ? {} : { params: c.params }),
    ...(c.events === undefined || c.events.length === 0 ? {} : { events: c.events }),
    ...(c.properties === undefined || c.properties.length === 0 ? {} : { properties: c.properties }),
  };
  return Object.keys(fields).length === 0 ? {} : { fields };
}

/**
 * Extract import records from the tree-sitter AST.
 *
 * Handles named imports (`import { foo } from './bar'`) and default imports
 * (`import foo from './bar'`, stored as the name `default` under the alias
 * `foo`, D130). Side-effect imports (`import './side-effect'`) and namespace
 * imports are recorded with an empty `symbols` array; a namespace import has
 * its local name in `aliases`, under `WHOLE_MODULE`.
 *
 * Specifier-to-file resolution (relative probing, tsconfig aliases, workspace
 * packages) is NOT done here — it needs project context and is applied by
 * `extract.ts` via the import resolver (§13.7).
 */
export function extractImports(parsedTree: Tree, _filePath: string): ImportRecord[] {
  const topLevel = nodeChildren(parsedTree.rootNode);
  const imports: ImportRecord[] = [];
  const exportedLocals = localsExportedByName(topLevel);

  for (const node of topLevel) {
    if (nodeType(node) !== 'import_statement') continue;

    // Module specifier: find the string child (quoted module path).
    const moduleNode = findChildByType(node, 'string');
    if (moduleNode === null) continue;
    // Strip surrounding quotes (' or ").
    const module = moduleNode.text.slice(1, -1);

    // Placeholder classification; extract.ts re-resolves authoritatively via
    // the import resolver (§13.7 — tsconfig aliases, workspace packages,
    // extension probing, symlink realpath). `resolvedPath` is filled there.
    const isExternal = !module.startsWith('.') && !module.startsWith('/');
    const resolvedPath: string | null = null;

    // Extract named imports from the import_clause.
    const symbols: string[] = [];
    // A Map, not an object: a local name may be `__proto__`, which assigned as
    // a key of an object sets its prototype and stores nothing (D139).
    const aliases = new Map<string, string>();
    let exportedAs: readonly string[] = [];
    const importClause = findChildByType(node, 'import_clause');
    if (importClause !== null) {
      // `import X from` is `import { default as X } from` and is stored as it.
      const defaultLocal = defaultImportName(importClause);
      if (defaultLocal !== undefined) {
        symbols.push('default');
        aliases.set(defaultLocal, 'default');
      }
      // `import * as ns from` lists no name. The local name is kept, as the
      // name of all of the module, for a file that goes on to export `ns`.
      const namespaceImport = findChildByType(importClause, 'namespace_import');
      const namespaceLocal = namespaceImport === null ? undefined : findChildByType(namespaceImport, 'identifier')?.text;
      if (namespaceLocal !== undefined) aliases.set(namespaceLocal, WHOLE_MODULE);
      // `import type * as ns` binds nothing that can be called through.
      const isTypeOnly = nodeChildren(node).some((child) => nodeType(child) === 'type');
      exportedAs = namespaceLocal === undefined || isTypeOnly ? [] : exportedLocals.get(namespaceLocal) ?? [];
      const namedImports = findChildByType(importClause, 'named_imports');
      if (namedImports !== null) {
        for (const specifier of nodeNamedChildren(namedImports)) {
          if (nodeType(specifier) !== 'import_specifier') continue;
          const name = specifierName(specifier, 'name');
          if (name === undefined) continue;
          symbols.push(name);
          const local = specifierName(specifier, 'alias');
          if (local !== undefined && local !== name) aliases.set(local, name);
        }
      }
    }

    imports.push({ module, symbols, ...renamedBy(aliases), ...(exportedAs.length > 0 ? { exportedAs } : {}), isExternal, resolvedPath });
  }

  // `export * as ns from './x'` binds nothing in the file and exports all of
  // `./x` as `ns`. It gets an import row, which is where that is recorded and
  // what keeps the path the specifier resolves to current.
  for (const node of topLevel) {
    if (nodeType(node) !== 'export_statement' || isTypeOnlyExport(node)) continue;
    const exportedName = namespaceExportName(node);
    const moduleNode = findChildByType(node, 'string');
    if (exportedName === undefined || moduleNode === null) continue;
    const module = moduleNode.text.slice(1, -1);
    imports.push({ module, symbols: [], exportedAs: [exportedName], isExternal: !module.startsWith('.') && !module.startsWith('/'), resolvedPath: null });
  }

  // `const { X } = await import('./x')`, anywhere in the file: the file imports
  // `X` from `./x` as surely as a static import does. A call of `X` is placed
  // by this row, and repair finds the file by it when `./x` changes. After the
  // static rows, so a lookup by name still finds a static import first.
  // The row is one per module for the whole file, so a local name written in
  // two scopes for two exports keeps the first.
  const dynamic = new Map<string, { symbols: string[]; aliases: Map<string, string> }>();
  const visit = (node: SyntaxNode): void => {
    if (nodeType(node) === 'variable_declarator') {
      for (const { local, binding } of destructuredFromDynamicImport(node)) {
        const row = dynamic.get(binding.module) ?? { symbols: [], aliases: new Map<string, string>() };
        if (!row.symbols.includes(binding.exported)) row.symbols.push(binding.exported);
        if (local !== binding.exported && !row.aliases.has(local)) row.aliases.set(local, binding.exported);
        dynamic.set(binding.module, row);
      }
    }
    for (const child of nodeNamedChildren(node)) visit(child);
  };
  visit(parsedTree.rootNode);
  for (const [module, { symbols, aliases }] of dynamic) {
    imports.push({ module, symbols, ...renamedBy(aliases), isExternal: !module.startsWith('.') && !module.startsWith('/'), resolvedPath: null });
  }

  return imports;
}

/** The `aliases` field of an import record, absent when nothing is renamed. */
/** `ns` of `export * as ns from`, or undefined for any other statement. */
function namespaceExportName(exportStatement: SyntaxNode): string | undefined {
  const namespaceExport = findChildByType(exportStatement, 'namespace_export');
  // Not the first child: a comment may stand before the name. A name written
  // as a string is stored without its quotes, as an import of it is (D139).
  const name = namespaceExport === null ? undefined : nodeNamedChildren(namespaceExport).find((child) => nodeType(child) !== 'comment');
  if (name === undefined) return undefined;
  return nodeType(name) === 'string' ? name.text.slice(1, -1) : name.text;
}

/**
 * `export type { a }` and `export type * as ns from`: nothing that can be
 * called. The grammar (tree-sitter-typescript 0.23.2) reads the `type` of the
 * second as an error. Only an error that is the word counts.
 */
function isTypeOnlyExport(exportStatement: SyntaxNode): boolean {
  return nodeChildren(exportStatement).some(
    (child) => nodeType(child) === 'type' || (nodeType(child) === 'ERROR' && child.text === 'type'),
  );
}

/**
 * For each local name a top-level `export { local }` or `export { local as
 * other }` names, the names it is exported under. Statements with a `from` and
 * type-only ones are left out.
 */
function localsExportedByName(topLevel: readonly SyntaxNode[]): Map<string, string[]> {
  const exported = new Map<string, string[]>();
  for (const node of topLevel) {
    if (nodeType(node) !== 'export_statement' || hasFromClause(node) || isTypeOnlyExport(node)) continue;
    const clause = getWrappedDeclaration(node) === null ? findChildByType(node, 'export_clause') : null;
    for (const spec of clause === null ? [] : nodeNamedChildren(clause)) {
      if (nodeType(spec) !== 'export_specifier' || nodeChildren(spec).some((child) => nodeType(child) === 'type')) continue;
      const local = specifierName(spec, 'name');
      if (local === undefined) continue;
      const names = exported.get(local) ?? [];
      names.push(specifierName(spec, 'alias') ?? local);
      exported.set(local, names);
    }
  }
  return exported;
}

function renamedBy(aliases: ReadonlyMap<string, string>): { aliases?: Readonly<Record<string, string>> } {
  // `Object.fromEntries` defines each key as the object's own, `__proto__` too.
  return aliases.size > 0 ? { aliases: Object.fromEntries(aliases) } : {};
}

/**
 * Extract graph edge records from a parsed tree:
 *   - IMPLEMENTS  — class → interface (`implements` clause)
 *   - EXTENDS     — class/interface → its base (`extends` clause)
 *   - PARENT_OF   — class → its method symbols
 *   - POTENTIAL_CALL — caller symbol → statically-resolved callee (§10.3.1)
 *
 * Edge records use symbol *names*; `insertEdges` resolves them to ids after all
 * files' symbols are inserted (two-pass requirement). A POTENTIAL_CALL whose
 * callee name is not a known indexed symbol is dropped there — that is how the
 * "only a known symbol becomes a verified edge" rule from §10.3 is enforced.
 *
 * `src` is the raw source, used to attach the call-site line + context.
 *
 * `onCallSite` (D7, Stage 4) is an optional diagnostics seam: when provided,
 * it is invoked exactly once per `call_expression` node returned by
 * `collectCalls`, classifying the outcome of resolving that call. It exists
 * to make the invariant "every visited call yields an edge or a recorded
 * drop-reason" assertable in tests (`call-oracle.test.ts`); it is not
 * persisted, configured, or surfaced in any tool response — a future
 * instrumentation hook (E2's registered corpus measurement), not a shipped
 * feature. Leaving it `undefined` (the default) costs one `undefined`-check
 * per call site and zero allocation on the production path.
 */
export function extractEdges(
  parsedTree: Tree,
  filePath: string,
  src: string,
  onCallSite?: (outcome: CallSiteOutcome) => void,
): EdgeRecord[] {
  const lines = src.split('\n');
  const topLevel = nodeChildren(parsedTree.rootNode);
  const edges: EdgeRecord[] = [];
  const isJavaScript = languageFromExt(extname(filePath)) === 'javascript';
  if (isJavaScript) javaScriptTrees.add(parsedTree);

  // File-scoped callables: named imports + same-file top-level symbol names.
  // An import is in scope under its local name (`Y` of `import { X as Y }`);
  // `importBindings` keeps what that name is in its module (D106).
  const importBindings = namedImportBindings(topLevel);
  const importedNames = [...importBindings.keys()];
  const namespaceModules = namespaceImportModules(topLevel);
  const sameFileNames: string[] = [];
  for (const node of topLevel) {
    if (nodeType(node) === 'import_statement') continue;
    const decl = topLevelDeclaration(node);
    if (decl === null) continue;
    sameFileNames.push(...declaredNames(decl));
  }

  const seedFileScope = (env: LocalTypeEnvironment): void => {
    for (const n of importedNames) env.recordImport(n);
    for (const [local, module] of namespaceModules) env.recordNamespaceImport(local, module);
    for (const n of sameFileNames) env.recordSameFileSymbol(n);
  };

  if (!isJavaScript) emitReturnTypes(topLevel, edges);
  if (!isJavaScript) emitMadeConstants(topLevel, edges);
  if (!isJavaScript) emitBoundConstants(topLevel, edges);
  emitExportedNames(topLevel, edges, isJavaScript);
  emitModuleAugmentations(topLevel, edges);

  // What is written outside every declaration with a row runs as the file
  // loads, and the file's own row is its caller (R-15). Not where a function
  // cut short may have left its body up here: its calls are not the file's.
  const isWhole = !mayHaveLooseBodies(parsedTree);
  const emitTopLevelCalls = (code: SyntaxNode): void => {
    if (isWhole) emitCallEdges(FILE_TOP_LEVEL, FILE_TOP_LEVEL_LINE, null, code, edges, seedFileScope, lines, [], onCallSite);
  };

  for (const node of topLevel) {
    const declNode = topLevelDeclaration(node);
    if (declNode === null) {
      const unnamed = unnamedDefaultOf(node, topLevel, filePath);
      const body = unnamed?.value.childForFieldName('body') ?? null;
      if (unnamed?.kind === 'class') {
        emitClassEdges(unnamed.value, edges, seedFileScope, lines, onCallSite, isJavaScript, unnamed.name);
      } else if (unnamed?.kind === 'function' && body !== null) {
        const params = unnamed.value.childForFieldName('parameters') ?? unnamed.value.childForFieldName('parameter');
        emitCallEdges(unnamed.name, nodeStartLine(unnamed.value), params, body, edges, seedFileScope, lines, [], onCallSite);
      } else if (nodeType(node) !== 'import_statement') {
        emitTopLevelCalls(node);
      }
      continue;
    }
    const t = nodeType(declNode);

    if (t === 'class_declaration' || t === 'abstract_class_declaration') {
      emitClassEdges(declNode, edges, seedFileScope, lines, onCallSite, isJavaScript);
    } else if (t === 'interface_declaration') {
      emitInterfaceEdges(declNode, edges);
    } else if (t === 'type_alias_declaration') {
      emitAliasEdges(declNode, edges);
    } else if (t === 'function_declaration' || t === 'generator_function_declaration') {
      const name = declNode.childForFieldName('name')?.text ?? null;
      const body = declNode.childForFieldName('body');
      if (name !== null && body !== null) {
        emitCallEdges(name, nodeStartLine(declNode), declNode.childForFieldName('parameters'), body, edges, seedFileScope, lines, [], onCallSite);
      }
    } else if (isVariableDeclaration(declNode)) {
      const declarators = declaratorsOf(declNode);
      if (declarators.every(({ fn }) => fn === null)) emitTopLevelCalls(declNode);
      else declarators.forEach(({ node: declarator, names: [name], fn }, index) => {
        if (fn === null || name === undefined) {
          emitTopLevelCalls(declarator);
          return;
        }
        const body = fn.childForFieldName('body');
        // The line its row is stored with: the statement's for the first name.
        const line = nodeStartLine(index === 0 ? declNode : declarator);
        if (body !== null) emitCallEdges(name, line, fn.childForFieldName('parameters') ?? fn.childForFieldName('parameter'), body, edges, seedFileScope, lines, [], onCallSite);
      });
    } else {
      emitTopLevelCalls(declNode);
    }
  }

  // A type-only import beside a value of the file with the same name: a use of
  // the name as a value is the file's own, the import is the type (D178).
  const valueBindings = new Map([...importBindings].filter(([local, binding]) => binding.typeOnly !== true || !sameFileNames.includes(local)));
  return edges.map((edge) => placedByImport(edge, usesNameAsType(edge) ? importBindings : valueBindings, valueBindings, namespaceModules));
}

/**
 * Whether a record reads the first name of its `toName` as a type: the type of
 * a parameter or a field, an `implements`, and the type a member is declared
 * with. Every other record is a call or construction of a value. An `extends`
 * is read as a value, since a class extends one, and an interface that extends
 * a type-only import beside a value of that name loses its edge, not gains a
 * wrong one.
 */
function usesNameAsType(edge: EdgeRecord): boolean {
  if (edge.edgeType === 'IMPLEMENTS') return true;
  if (edge.edgeType === 'TYPED_AS') return edge.member?.constructed !== true;
  return edge.resolution === 'field_type' || edge.resolution === 'parameter_type';
}

/**
 * Say where a record's first name comes from, and name it as its module does.
 * A member (`PARENT_OF`) and a call the scope placed in this file are left as
 * they are: the file is their evidence.
 */
function placedByImport(
  edge: EdgeRecord,
  importBindings: ReadonlyMap<string, ImportBinding>,
  valueBindings: ReadonlyMap<string, ImportBinding>,
  namespaceModules: ReadonlyMap<string, string>,
): EdgeRecord {
  // What a call is given and what makes a constant are values, whatever the record is.
  const withArguments = edge.through === undefined ? edge : { ...edge, through: edge.through.map((step) => argumentsPlacedByImport(step, valueBindings)) };
  if (edge.edgeType === 'PARENT_OF' || edge.resolution === 'same_file' || edge.resolution === 'this_method') return withArguments;
  // Already placed, by a dynamic import in the function that makes the call.
  if (edge.importModule !== undefined) return withArguments;
  const withMaker = withArguments.member?.madeBy === undefined ? withArguments : { ...withArguments, member: { ...withArguments.member, madeBy: makerPlacedByImport(withArguments.member.madeBy, valueBindings) } };
  const dot = edge.toName.indexOf('.');
  const head = dot === -1 ? edge.toName : edge.toName.slice(0, dot);
  // `ns::T` is `T` of the module `import * as ns` names, as a call `ns.f()` is `f` of it.
  const qualifier = head.indexOf(NAMESPACE_QUALIFIER);
  if (qualifier !== -1) {
    const module = namespaceModules.get(head.slice(0, qualifier));
    if (module === undefined) return { ...withMaker, importModule: null };
    const placed = { ...withMaker, toName: `${head.slice(qualifier + NAMESPACE_QUALIFIER.length)}${dot === -1 ? '' : edge.toName.slice(dot)}`, importModule: module };
    return edge.edgeType === 'EXTENDS' || edge.edgeType === 'IMPLEMENTS' ? { ...placed, viaNamespace: true as const } : placed;
  }
  const binding = importBindings.get(head);
  if (binding === undefined) return { ...withMaker, importModule: null };
  return { ...withMaker, toName: `${binding.exported}${dot === -1 ? '' : edge.toName.slice(dot)}`, importModule: binding.module };
}

/** `placedByImport` for the function a constant was made by. */
function makerPlacedByImport(madeBy: MadeBy, importBindings: ReadonlyMap<string, ImportBinding>): MadeBy {
  const binding = importBindings.get(madeBy.name);
  return binding === undefined ? { ...madeBy, importModule: null } : { ...madeBy, name: binding.exported, importModule: binding.module };
}

/** `placedByImport` for the names written as the arguments of a step's call. */
function argumentsPlacedByImport(step: ChainStep, importBindings: ReadonlyMap<string, ImportBinding>): ChainStep {
  if (step.args === undefined) return step;
  const placed = step.args.map((given): StepArgument | null => {
    if (given === null) return null;
    // A call's own arguments are placed as the call's are.
    const argument = given.called === undefined ? given : { ...given, called: { ...given.called, through: given.called.through.map((inner) => argumentsPlacedByImport(inner, importBindings)) } };
    if (argument.importModule !== undefined) return argument;
    const binding = importBindings.get(argument.name);
    return binding === undefined ? { ...argument, importModule: null } : { ...argument, name: binding.exported, importModule: binding.module };
  });
  return { ...step, args: placed };
}

/** IMPLEMENTS + EXTENDS + PARENT_OF + per-method POTENTIAL_CALL for one class. */
function emitClassEdges(
  classNode: SyntaxNode,
  edges: EdgeRecord[],
  seedFileScope: (env: LocalTypeEnvironment) => void,
  lines: readonly string[],
  onCallSite?: (outcome: CallSiteOutcome) => void,
  isJavaScript = false,
  defaultName: string | null = null,
): void {
  const className = defaultName ?? classNode.childForFieldName('name')?.text ?? null;
  if (className === null) return;
  const classLine = nodeStartLine(classNode);

  // tree-sitter-typescript wraps extends/implements in a `class_heritage` node.
  const heritage = findChildByType(classNode, 'class_heritage');
  const implClause = heritage !== null
    ? findChildByType(heritage, 'implements_clause')
    : findChildByType(classNode, 'implements_clause');
  if (implClause !== null) {
    for (const typeRef of nodeNamedChildren(implClause)) {
      const ifaceName = typeRefName(typeRef);
      if (ifaceName !== null) edges.push({ fromName: className, fromLine: classLine, toName: ifaceName, edgeType: 'IMPLEMENTS' });
    }
  }

  // EXTENDS: the `extends` clause names the base class. `baseClassName` is
  // also the F4 `super_method` receiver binding's type below — captured here
  // rather than re-derived so the binding and the edge agree by construction.
  const extendsClause = heritage !== null
    ? findChildByType(heritage, 'extends_clause')
    : findChildByType(classNode, 'extends_clause');
  let baseClassName: string | null = null;
  if (extendsClause !== null) {
    for (const typeRef of nodeNamedChildren(extendsClause)) {
      const name = typeRefName(typeRef);
      if (name !== null) {
        baseClassName = name;
        edges.push({ fromName: className, fromLine: classLine, toName: name, edgeType: 'EXTENDS' });
        break; // a class extends at most one base
      }
    }
    // `extends mixin(Base)`, `extends ns.Base`: a parent all the same, and one
    // that is never placed, so a member is not looked for past this class.
    if (baseClassName === null) edges.push({ fromName: className, fromLine: classLine, toName: UNNAMED_PARENT, edgeType: 'EXTENDS' });
  }

  // A decorator written before `export` is a child of the export statement.
  const exportNode = classNode.parent !== null && nodeType(classNode.parent) === 'export_statement' ? classNode.parent : null;
  const classDecorators = [...(exportNode === null ? [] : decoratorsOf(exportNode)), ...decoratorsOf(classNode)];
  emitDecoratorEdges(className, classLine, classDecorators, edges, seedFileScope, lines, onCallSite);

  const bodyNode = classNode.childForFieldName('body') ?? findChildByType(classNode, 'class_body');
  if (bodyNode === null) return;
  // In JavaScript what a member is can be said by an assignment to `this.a`
  // anywhere in the class, or by a JSDoc tag, neither of which is read (D181).
  if (!isJavaScript) emitMemberTypes(className, classLine, bodyNode, edges);

  // Class-wide receiver bindings: constructor parameter properties + fields,
  // plus F4's `this`/`super` bindings — riding the same receiver-binding
  // machinery LocalTypeEnvironment already provides for `field_type` etc.,
  // per §10.3.1 "Method calls on super and this". No `super` binding when
  // there is no parent class: an unresolvable super-call must fall through
  // to the identifier_fts potential set, never guess a target.
  const classScopeBindings: ReceiverBinding[] = [
    ...collectClassFieldBindings(bodyNode),
    { receiver: 'this', type: className, resolution: 'this_method' },
  ];
  if (baseClassName !== null) {
    classScopeBindings.push({ receiver: 'super', type: baseClassName, resolution: 'super_method' });
  }
  // In JavaScript a field can be set again to anything, and nothing says what it is.
  const fieldSources = isJavaScript ? [] : collectFieldSources(bodyNode);
  const fieldLiterals = isJavaScript ? [] : collectFieldLiterals(bodyNode);

  // A method's decorators are not its children: they come before it in the body.
  let decoratorsBefore: SyntaxNode[] = [];
  for (const member of nodeNamedChildren(bodyNode)) {
    const mt = nodeType(member);
    if (mt === 'decorator') {
      decoratorsBefore.push(member);
      continue;
    }
    // A comment between a decorator and its method does not part them.
    if (mt === 'comment') continue;
    const memberDecorators = decoratorsBefore;
    decoratorsBefore = [];
    if (mt === 'public_field_definition') {
      // A field has no symbol of its own, so a call in its initializer is the
      // class's (D098), and so are its decorators.
      emitDecoratorEdges(className, classLine, decoratorsOf(member), edges, seedFileScope, lines, onCallSite);
      const value = member.childForFieldName('value');
      if (value !== null) {
        // A static field's initializer has the class for its `this`, as a static method has.
        emitCallEdges(className, classLine, null, value, edges, seedFileScope, lines, classScopeBindings, onCallSite, isStaticMember(member), fieldSources, fieldLiterals);
      }
      continue;
    }
    if (mt === 'class_static_block') {
      // It runs as the class is made and has no name: its calls are the class's, as a static field's are (D381).
      const block = findChildByType(member, 'statement_block');
      if (block !== null) emitCallEdges(className, classLine, null, block, edges, seedFileScope, lines, classScopeBindings, onCallSite, true, fieldSources, fieldLiterals);
      continue;
    }
    if (!isMethodMember(member, bodyNode)) continue;
    const methodName = member.childForFieldName('name')?.text ?? null;
    if (methodName === null) continue;

    const memberLine = nodeStartLine(member);
    edges.push({
      fromName: className,
      fromLine: classLine,
      toName: `${className}.${methodName}`,
      toLine: memberLine,
      edgeType: 'PARENT_OF',
    });

    const parameters = member.childForFieldName('parameters');
    const parameterDecorators = parameters === null ? [] : nodeNamedChildren(parameters).flatMap(decoratorsOf);
    emitDecoratorEdges(`${className}.${methodName}`, memberLine, [...memberDecorators, ...parameterDecorators], edges, seedFileScope, lines, onCallSite);

    const body = member.childForFieldName('body');
    if (body === null) continue; // abstract / no body
    emitCallEdges(
      `${className}.${methodName}`,
      memberLine,
      parameters,
      body,
      edges,
      seedFileScope,
      lines,
      classScopeBindings,
      onCallSite,
      isStaticMember(member),
      fieldSources,
      fieldLiterals,
    );
  }
}

function decoratorsOf(node: SyntaxNode): SyntaxNode[] {
  return nodeNamedChildren(node).filter((child) => nodeType(child) === 'decorator');
}

/**
 * What the decorators on a class, its members and their parameters name. Of
 * `@a.b(c)` it is `a.b`: the arguments are not the decorator.
 */
function decoratorNamesOf(classNode: SyntaxNode, body: SyntaxNode | null): string[] {
  const members = body === null ? [] : nodeNamedChildren(body);
  const parameters = members.flatMap((member) => {
    const list = member.childForFieldName('parameters');
    return list === null ? [] : nodeNamedChildren(list);
  });
  const exported = classNode.parent !== null && nodeType(classNode.parent) === 'export_statement' ? [classNode.parent] : [];
  return [...exported, classNode, ...(body === null ? [] : [body]), ...members, ...parameters].flatMap(decoratorsOf).flatMap((decorator) => {
    const [named] = nodeNamedChildren(decorator);
    if (named === undefined) return [];
    return [(nodeType(named) === 'call_expression' ? named.childForFieldName('function') ?? named : named).text];
  });
}

/**
 * A decorator written as a call (`@name(...)`) is a call from the declaration
 * it is on, and so is every call in its arguments. `@name` with no parentheses
 * is not read: it is not a call expression, and the scorecard's reference has
 * no pair for one (checker-widening, spike s6).
 *
 * The scope is given no class bindings. `this` in a decorator's arguments is
 * not the instance, so `this.m()` there is not the class's `m`.
 */
function emitDecoratorEdges(
  fromName: string,
  fromLine: number,
  decorators: readonly SyntaxNode[],
  edges: EdgeRecord[],
  seedFileScope: (env: LocalTypeEnvironment) => void,
  lines: readonly string[],
  onCallSite?: (outcome: CallSiteOutcome) => void,
): void {
  for (const decorator of decorators) {
    const call = nodeNamedChildren(decorator)[0] ?? null;
    if (call === null || nodeType(call) !== 'call_expression') continue;
    emitCallEdges(fromName, fromLine, null, call, edges, seedFileScope, lines, [], onCallSite);
  }
}

/** PARENT_OF for each method of an interface, and EXTENDS for each interface it extends. */
function emitInterfaceEdges(ifaceNode: SyntaxNode, edges: EdgeRecord[]): void {
  const name = ifaceNode.childForFieldName('name')?.text ?? null;
  if (name === null) return;
  const body = ifaceNode.childForFieldName('body');
  if (body !== null) emitMemberTypes(name, nodeStartLine(ifaceNode), body, edges);
  for (const member of interfaceMethodsOf(ifaceNode)) {
    edges.push({
      fromName: name,
      fromLine: nodeStartLine(ifaceNode),
      toName: `${name}.${member.childForFieldName('name')?.text ?? ''}`,
      toLine: nodeStartLine(member),
      edgeType: 'PARENT_OF',
    });
  }
  const extendsClause = findChildByType(ifaceNode, 'extends_type_clause')
    ?? findChildByType(ifaceNode, 'extends_clause');
  if (extendsClause === null) return;
  for (const typeRef of typesIn(extendsClause)) {
    const baseName = typeRefName(typeRef);
    // A parent with no one name (`ns.T`) is kept as a parent that is never
    // placed: a member may be its own (D174).
    edges.push({ fromName: name, fromLine: nodeStartLine(ifaceNode), toName: baseName ?? UNNAMED_PARENT, edgeType: 'EXTENDS' });
  }
}

/**
 * What a type alias is made of, as far as a call of a member on it goes: the
 * types it names, in the order written, and the members its object types
 * declare, which have no row.
 */
interface AliasParts {
  readonly parents: string[];
  readonly members: Set<string>;
  /** Whether every part was read. */
  readonly isWhole: boolean;
  /** Whether the parents are the members of a union, any one of which a value may be. */
  readonly isUnion: boolean;
}

/**
 * The parts of a type alias up to the first that cannot be read. `X`, `X<…>`
 * and `Readonly<X>` are `X`; an intersection is its members in order; an
 * object type is the names it declares; `ns.T` is the object type a namespace
 * of the file declares as `T`. A mapped type, a union, a type parameter,
 * `Pick<…>` and anything else end the reading: a member found after one could be its own.
 */
function aliasPartsOf(aliasNode: SyntaxNode): AliasParts {
  const parts = { parents: [], members: new Set<string>() };
  const value = aliasNode.childForFieldName('value');
  if (value !== null && nodeType(unparenthesized(value)) === 'union_type') return unionPartsOf(unparenthesized(value));
  return { ...parts, isWhole: value !== null && readAliasParts(value, parts, true, 0), isUnion: false };
}

/**
 * The parts of an alias written as a union. `X | undefined` is `X`. A union
 * of two or more is read only when each member is one name: a member that is
 * an object type, an intersection or anything unread leaves the alias unread.
 */
function unionPartsOf(union: SyntaxNode): AliasParts {
  const present = membersOf(union).filter((member) => !(nodeType(member) === 'literal_type' && (member.text === 'undefined' || member.text === 'null')));
  const unread: AliasParts = { parents: [], members: new Set(), isWhole: false, isUnion: false };
  const [only] = present;
  if (only === undefined) return unread;
  if (present.length === 1) {
    const parts = { parents: [], members: new Set<string>() };
    return { ...parts, isWhole: readAliasParts(only, parts, true, 0), isUnion: false };
  }
  const names = new Set<string>();
  for (const member of present) {
    const parts: { parents: string[]; members: Set<string> } = { parents: [], members: new Set() };
    const isRead = readAliasParts(member, parts, true, 0);
    const [name] = parts.parents;
    if (!isRead || name === undefined || parts.parents.length !== 1 || parts.members.size > 0) return unread;
    names.add(name);
  }
  return { parents: [...names], members: new Set(), isWhole: true, isUnion: true };
}

/** Reads `type` into `parts`. False when it, or a part of it, could not be read. */
function readAliasParts(type: SyntaxNode, parts: Pick<AliasParts, 'parents' | 'members'>, mayName: boolean, depth: number): boolean {
  if (depth > 8) return false;
  const read = (inner: SyntaxNode | undefined): boolean => inner !== undefined && readAliasParts(inner, parts, mayName, depth + 1);
  const t = nodeType(type);
  if (t === 'parenthesized_type') return read(typesIn(type)[0]);
  if (t === 'intersection_type') return membersOf(type).every(read);
  if (t === 'object_type') {
    for (const member of typesIn(type)) {
      const mt = nodeType(member);
      if (mt === 'property_signature' || mt === 'method_signature') {
        const name = member.childForFieldName('name');
        if (name === null || nodeType(name) !== 'property_identifier') return false;
        parts.members.add(name.text);
      } else if (mt !== 'index_signature' || findChildByType(member, 'mapped_type_clause') !== null) {
        return false;
      }
    }
    return true;
  }
  if (t === 'nested_type_identifier') {
    // The names a namespace's type is written with are the namespace's, so
    // only an object type is read there.
    const held = namespaceTypeOf(type);
    return held !== null && readAliasParts(held, parts, false, depth + 1);
  }
  const name = t === 'generic_type' ? type.childForFieldName('name') : type;
  if (name === null || nodeType(name) !== 'type_identifier' || !mayName) return false;
  if (typeParameterAround(name, name.text) !== null) return false;
  if (t === 'generic_type' && !isTypeNameOfFile(name, name.text)) {
    const first = typesIn(type.childForFieldName('type_arguments') ?? type)[0];
    // `Record<…>` declares no member by name.
    if (name.text === 'Record') return true;
    // `Pick<X, …>` has some of the members of `X`: one it leaves out is looked
    // for in the parts after it, and which those are is not stored.
    if (name.text === 'Pick' || name.text === 'Omit') return false;
    if (SAME_MEMBERS_WRAPPERS.has(name.text)) return read(first);
  }
  parts.parents.push(name.text);
  return true;
}

/** The type a namespace declared at the top of the file holds under `ns.T`, or null. */
function namespaceTypeOf(nested: SyntaxNode): SyntaxNode | null {
  const [namespace, name] = typesIn(nested);
  if (namespace === undefined || name === undefined || nodeType(namespace) !== 'identifier') return null;
  let root = nested;
  while (root.parent !== null) root = root.parent;
  const unwrapped = (statement: SyntaxNode): SyntaxNode => {
    const t = nodeType(statement);
    const inner = t === 'export_statement' ? statement.childForFieldName('declaration') : t === 'expression_statement' || t === 'ambient_declaration' ? nodeNamedChildren(statement)[0] ?? null : null;
    return inner === null ? statement : unwrapped(inner);
  };
  const declared = nodeNamedChildren(root).map(unwrapped).filter((d) => (nodeType(d) === 'internal_module' || nodeType(d) === 'module') && d.childForFieldName('name')?.text === namespace.text);
  // A namespace written twice is one namespace; which part holds the type is not looked for.
  const body = declared.length === 1 ? declared[0]?.childForFieldName('body') ?? null : null;
  if (body === null) return null;
  const aliases = nodeNamedChildren(body).map(unwrapped).filter((d) => d.childForFieldName('name')?.text === name.text);
  const alias = aliases.length === 1 ? aliases[0] : undefined;
  return alias !== undefined && nodeType(alias) === 'type_alias_declaration' ? alias.childForFieldName('value') : null;
}

/** MADE_OF for each type a type alias names, so that a member is looked for in them. */
function emitAliasEdges(aliasNode: SyntaxNode, edges: EdgeRecord[]): void {
  const name = aliasNode.childForFieldName('name')?.text ?? null;
  if (name === null) return;
  const parts = aliasPartsOf(aliasNode);
  for (const parent of parts.parents) {
    edges.push({ fromName: name, fromLine: nodeStartLine(aliasNode), toName: parent, edgeType: parts.isUnion ? 'ONE_OF' : 'MADE_OF' });
  }
  const value = aliasNode.childForFieldName('value');
  if (value !== null) emitAliasMemberTypes(name, nodeStartLine(aliasNode), objectTypesOf(value), edges);
}

/**
 * A `TYPED_AS` record for each property the object types of a type alias say
 * the type of, as `emitMemberTypes` records an interface's. A name two of the
 * object types declare has none: what the member is, is then both. A method
 * has none either: one a part of the alias written before declares too is
 * that part's when called, and what that returns is not what is written here.
 */
function emitAliasMemberTypes(aliasName: string, aliasLine: number, written: readonly SyntaxNode[], edges: EdgeRecord[]): void {
  const members = written.flatMap((objectType) => nodeNamedChildren(objectType));
  const declared = new Map<string, number>();
  for (const member of members) {
    const name = member.childForFieldName('name');
    const spelled = name === null ? null : fieldNameOf(name);
    if (spelled !== null) declared.set(spelled, (declared.get(spelled) ?? 0) + 1);
  }
  for (const member of members) {
    const name = member.childForFieldName('name');
    if (nodeType(member) !== 'property_signature' || name === null || !WRITTEN_MEMBER_NAMES.has(nodeType(name)) || declared.get(name.text) !== 1) continue;
    const type = declaredTypeIn(findChildByType(member, 'type_annotation'));
    if (type === null) continue;
    const about: TypedMember = { name: name.text, isStatic: false, isCall: false, awaited: type.awaited, ...(type.name === null ? { self: true as const } : {}) };
    edges.push({ fromName: aliasName, fromLine: aliasLine, toName: type.name ?? aliasName, edgeType: TYPED_AS, member: about });
    for (const [at, later] of type.more.entries()) edges.push({ fromName: aliasName, fromLine: aliasLine, toName: later, edgeType: TYPED_AS, member: { ...about, part: at + 1 } });
  }
}

/**
 * The object types a type alias writes out as itself or as parts of its
 * intersection, in parentheses or not. What they say a member is, the alias
 * says. None for a union: a value is then one of them, and which is not known.
 */
function objectTypesOf(type: SyntaxNode): SyntaxNode[] {
  const t = nodeType(type);
  if (t === 'object_type') return [type];
  if (t === 'parenthesized_type') return typesIn(type).slice(0, 1).flatMap(objectTypesOf);
  return t === 'intersection_type' ? membersOf(type).flatMap(objectTypesOf) : [];
}

/**
 * Line of the callee TOKEN itself — the method name for `obj.method()`, or
 * the identifier for a bare `foo()`. Deliberately NOT `call.startPosition`:
 * for a multi-line fluent/chained call (e.g. `program\n  .command(...)`),
 * the call_expression node's own start position is the RECEIVER's line, not
 * the line the call syntax actually appears on — which previously produced
 * a `context` string with no parentheses at all (e.g. the trimmed text
 * `program`), violating `EdgeRecord.context`'s "source text of the
 * call-site line" contract. Found by the D7 self-oracle test running over
 * mast's own `src/` corpus (`cli/index-cmd.ts`, `program.command(...)`);
 * see IMPLEMENTATION_PLAN.md's D7 result for the finding.
 */
function calleeLine(call: SyntaxNode): number {
  const fn = call.childForFieldName('function') ?? nodeNamedChildren(call)[0] ?? null;
  if (fn !== null && nodeType(fn) === 'member_expression') {
    const property = fn.childForFieldName('property');
    if (property !== null) return property.startLine;
  }
  return call.startLine;
}

/**
 * D7 (Stage 4) closed outcome union for the `onCallSite` diagnostics seam.
 * Every `call_expression` node `collectCalls` returns is classified into
 * EXACTLY one of these four buckets by `emitCallEdges` — that totality is
 * the self-oracle invariant `call-oracle.test.ts` asserts over mast's own
 * `src/` corpus:
 *
 * - `edge_emitted`: `parseCallee` extracted a receiver/method AND
 *   `LocalTypeEnvironment.resolveCall` linked it — a POTENTIAL_CALL edge
 *   was pushed.
 * - `unparseable_callee`: `parseCallee` returned null — the callee shape is
 *   not a bare identifier or a member-expression whose receiver
 *   `receiverString` can stringify (e.g. a chained call `getX().m()`, or a
 *   dynamic/computed receiver `registry['key'].m()`).
 * - `unresolved_receiver`: the callee parsed to a non-null receiver string
 *   (`repo`, `this.repo`, `this`, `super`, ...) but `resolveCall` found no
 *   binding for it — an unannotated local, a DI container lookup, or any
 *   other §10.3.1 "does NOT catch" receiver shape.
 * - `bare_call_unresolved`: the callee parsed as a receiver-less call
 *   (`foo()`) but the name matched neither an import nor a same-file symbol.
 *
 * **Boundary**: nested functions of every kind are inside this invariant
 * (D098), and so are the calls of a class declared in a body (L3), and so is
 * a decorator written as a call on a top-level class, its members or their
 * parameters, with the calls in its arguments (`emitDecoratorEdges`).
 */
export type CallSiteOutcome =
  | 'edge_emitted'
  | 'unparseable_callee'
  | 'unresolved_receiver'
  | 'bare_call_unresolved';

/**
 * Build the local type environment for a function/method scope and emit one
 * POTENTIAL_CALL edge per statically-resolvable call site in its body.
 */
function emitCallEdges(
  fromName: string,
  // The line of the declaration the scope is the body of, as its symbol has it.
  fromLine: number,
  paramsNode: SyntaxNode | null,
  bodyNode: SyntaxNode,
  edges: EdgeRecord[],
  seedFileScope: (env: LocalTypeEnvironment) => void,
  lines: readonly string[],
  // Class-wide bindings for a method scope: field/constructor-parameter
  // types (`this.x`) plus F4's `this`/`super` bindings. Empty for top-level
  // function/arrow scopes, which have no enclosing class.
  classScopeBindings: readonly ReceiverBinding[] = [],
  onCallSite?: (outcome: CallSiteOutcome) => void,
  // The scope is a static method, whose `this` is the class itself.
  isStaticScope = false,
  // The fields of the class around that are set from a call and say no type.
  fieldSources: readonly FieldSource[] = [],
  // The fields of the class around that are annotated with an object type written out.
  fieldLiterals: readonly FieldLiteral[] = [],
): void {
  const env = new LocalTypeEnvironment();
  seedFileScope(env);
  // A `this` parameter says what `this` is, in place of the method it is
  // written in (D170). Its type is read for the class and the side it names
  // (D171): only when that is this class on this method's own side is `this`
  // left as the class's own.
  const className = classScopeBindings.find((b) => b.receiver === 'this')?.type;
  const own: ClassSide | null = className === undefined ? null : { name: className, side: isStaticScope ? 'static' : 'instance' };
  const thisType = thisParameterType(paramsNode);
  const said = thisType === null ? own : classSideOf(thisType, own);
  const isOwn = said !== null && said.name === own?.name && said.side === own.side;
  if (said !== null && !isOwn) {
    // Stored as a call on a value of the class, or as one written on the class.
    env.recordReceiverType('this', said.name, said.side === 'static' ? 'static_method' : 'parameter_type');
  }
  for (const b of classScopeBindings) {
    // A field is read while `this` is the class, and on the side `this` is (D172).
    const isOfOtherSide = b.receiver.startsWith('this.') && (said === null || said.name !== className || (b.isStatic === true) !== (said.side === 'static'));
    if (isOfOtherSide || (b.receiver === 'this' && !isOwn)) continue;
    if (b.element !== undefined) env.recordElementType(b.receiver, b.type, b.resolution);
    else if (b.promise === undefined) env.recordReceiverType(b.receiver, b.type, b.resolution);
    if (b.promise !== undefined) env.recordPromiseValue(b.receiver, b.type, b.resolution);
  }
  if (paramsNode !== null) {
    for (const b of collectParamBindings(paramsNode)) {
      if (b.element !== undefined) env.recordElementType(b.receiver, b.type, b.resolution);
      else if (b.promise === undefined) env.recordReceiverType(b.receiver, b.type, b.resolution);
      if (b.promise !== undefined) env.recordPromiseValue(b.receiver, b.type, b.resolution);
    }
  }
  const names: ScopeNames = {
    declarations: localDeclarations(bodyNode),
    ownParams: withOwnName(ownParamNames(paramsNode), bodyNode),
    paramSources: parameterSources(paramsNode),
    paramLiterals: parameterLiterals(paramsNode),
    isStaticScope,
    // A field is read while `this` is the class, and on the side `this` is (D172).
    ...(isOwn
      ? {
          fieldSources: new Map(fieldSources.filter((f) => f.isStatic === isStaticScope).map((f) => [f.name, f.value])),
          fieldLiterals: new Map(fieldLiterals.filter((f) => f.isStatic === isStaticScope).map((f) => [f.name, f.literal])),
        }
      : {}),
  };

  const sites = collectCallSites(bodyNode, paramsNode);
  // A function passed as an argument is read a second time with the parameters
  // the declaration it is passed to writes for it (R-25).
  const callbackParameters = callbackParametersIn(env, sites, names);
  const withCallbacks = sitesWithCallbacks(sites, bodyNode, paramsNode, callbackParameters);
  for (const site of withCallbacks) {
    const { call } = site;
    const isConstruction = nodeType(call) === 'new_expression';
    const parsed = isConstruction ? parseConstructed(call) : parseCallee(call);
    if (parsed === null) {
      onCallSite?.('unparseable_callee');
      continue;
    }
    const linked = resolveCallSite(env, site, parsed, names, isConstruction);
    // `new X()` is placed like a bare call of `X` (an import or a same-file
    // declaration) and stored as a construction, so the graph writer can
    // choose between the class and its constructor.
    const resolved = linked !== null && isConstruction ? { ...linked, resolution: 'construction' as const } : linked;
    if (resolved === null) {
      onCallSite?.(parsed.receiver === null && parsed.constructed === undefined ? 'bare_call_unresolved' : 'unresolved_receiver');
      continue;
    }
    // A receiver declared with a union: one record for each name in it.
    const dot = resolved.callee.indexOf('.');
    const union = dot !== -1 && resolved.callee.slice(0, dot).includes(UNION_SEPARATOR) ? resolved.callee.slice(0, dot) : null;
    if (union !== null && resolved.resolution !== 'parameter_type' && resolved.resolution !== 'field_type') {
      onCallSite?.('unresolved_receiver');
      continue;
    }
    // Only a receiver with a declared type can be a union, and only one the call is written on.
    const isTested = (resolved.resolution === 'parameter_type' || resolved.resolution === 'field_type') && resolved.through === undefined && isReceiverTested(call);
    // A test may narrow the receiver to a type that redeclares the method, and a
    // type written through a namespace import is one no call was read through
    // before: such a call has no edge, rather than one the compiler may not take.
    // A local set from a call has the type that call returns, and a test narrows it as well.
    // A receiver read through a chain (a local set from `a.b()`) or from a call is narrowed by a test as well.
    const isQueried = !isTested
      && (((resolved.resolution === 'parameter_type' || resolved.resolution === 'field_type') && resolved.through === undefined)
        ? isReceiverQueried(call)
        : (resolved.resolution === 'return_type' || resolved.through !== undefined) && (isReceiverTested(call) || isReceiverQueried(call)));
    if ((isTested || isQueried) && resolved.callee.includes(NAMESPACE_QUALIFIER)) {
      onCallSite?.('unresolved_receiver');
      continue;
    }
    onCallSite?.('edge_emitted');
    const line = calleeLine(call);
    for (const callee of union === null ? [resolved.callee] : union.split(UNION_SEPARATOR).map((name) => `${name}${resolved.callee.slice(dot)}`)) {
      edges.push({
        fromName,
        fromLine,
        toName: callee,
        ...(union === null ? {} : { oneOf: union }),
        ...(isTested ? { receiverTested: true as const } : {}),
        ...(isOnAnAwaited(call) ? { receiverAwaited: true as const } : {}),
        ...(isQueried ? { receiverQueried: true as const } : {}),
        ...(resolved.importModule === undefined ? {} : { importModule: resolved.importModule }),
        ...(isStaticScope && OWN_CLASS_RESOLUTIONS.has(resolved.resolution) ? { inStaticMethod: true as const } : {}),
        ...(resolved.through === undefined ? {} : { through: resolved.through }),
        ...(resolved.callback === undefined ? {} : { callback: resolved.callback }),
        edgeType: 'POTENTIAL_CALL',
        resolution: resolved.resolution,
        callLine: line,
        context: (lines[line - 1] ?? '').trim(),
      });
    }
  }
}

/** The rules that read `this` or `super`, which a static method gives another meaning. */
const OWN_CLASS_RESOLUTIONS: ReadonlySet<CallerResolution> = new Set(['this_method', 'super_method']);

/** `import('./x')` with a literal specifier, awaited or not; the specifier, or null. */
function dynamicImportSpecifier(value: SyntaxNode | null): string | null {
  const call = value !== null && nodeType(value) === 'await_expression' ? nodeNamedChildren(value)[0] ?? null : value;
  if (call === null || nodeType(call) !== 'call_expression') return null;
  const callee = call.childForFieldName('function');
  const args = call.childForFieldName('arguments');
  const only = args !== null && nodeNamedChildren(args).length === 1 ? nodeNamedChildren(args)[0] ?? null : null;
  if (callee === null || nodeType(callee) !== 'import' || only === null || nodeType(only) !== 'string') return null;
  return only.text.slice(1, -1);
}

/** What each destructured name of `const { X, Y: Z } = await import('./x')` is in its module. */
function destructuredFromDynamicImport(declarator: SyntaxNode): { local: string; binding: ImportBinding }[] {
  const pattern = declarator.childForFieldName('name');
  const value = declarator.childForFieldName('value');
  if (pattern === null || nodeType(pattern) !== 'object_pattern') return [];
  // Only `await import(...)`: without the await the names are a promise's.
  const module = value !== null && nodeType(value) === 'await_expression' ? dynamicImportSpecifier(value) : null;
  if (module === null) return [];
  const found: { local: string; binding: ImportBinding }[] = [];
  for (const part of nodeNamedChildren(pattern)) {
    if (nodeType(part) === 'shorthand_property_identifier_pattern') {
      found.push({ local: part.text, binding: { exported: part.text, module } });
    } else if (nodeType(part) === 'pair_pattern') {
      const key = part.childForFieldName('key');
      const local = part.childForFieldName('value');
      if (key !== null && local !== null && nodeType(key) === 'property_identifier' && nodeType(local) === 'identifier') {
        found.push({ local: local.text, binding: { exported: key.text, module } });
      }
    }
  }
  return found;
}

interface ReceiverBinding {
  readonly receiver: string;
  readonly type: string;
  readonly resolution: CallerResolution;
  /** A `this.field` binding of a static field, which the class has and an instance has not. */
  readonly isStatic?: boolean;
  /** The element of an array-typed binding, for `receiver[i]` and a for-of over it (R-27). */
  readonly element?: string;
  /** The value of a `Promise<X>`-typed binding, which `.then`'s callback is given (P). */
  readonly promise?: string;
}

/** Constructor parameter properties + plain field declarations → `this.x` bindings. */
function collectClassFieldBindings(classBody: SyntaxNode): ReceiverBinding[] {
  const bindings: ReceiverBinding[] = [];
  for (const member of nodeNamedChildren(classBody)) {
    const mt = nodeType(member);
    if (mt === 'public_field_definition' || mt === 'property_signature') {
      const name = member.childForFieldName('name')?.text ?? null;
      // With no annotation, a field set from `new X()` is an X: what the value
      // `X` constructs, as for a local set that way, and not a type of the name (D206).
      // `new ns.X()` names a class of another module, which a `this.field`
      // binding cannot say (R-24), so it says nothing.
      const isAnnotated = findChildByType(member, 'type_annotation') !== null;
      const constructed = constructionIn(member.childForFieldName('value'));
      const type = isAnnotated ? annotationTypeName(member) : constructed !== null && constructed.qualifier === undefined ? constructed.className : null;
      if (name !== null && type !== null) bindings.push({ receiver: `this.${name}`, type, resolution: isAnnotated ? 'field_type' : 'new_expression', isStatic: isStaticMember(member) });
      // `tools!: Foo[]` also says what `this.tools[i]` and a for-of over it are.
      const element = isAnnotated ? elementTypeOf(findChildByType(member, 'type_annotation')) : null;
      if (name !== null && element !== null) bindings.push({ receiver: `this.${name}`, type: element, resolution: 'field_type', element, isStatic: isStaticMember(member) });
      // `pending!: Promise<Foo>` says what `this.pending.then((x) => …)` is given.
      const promise = isAnnotated ? promiseValueOf(findChildByType(member, 'type_annotation')) : null;
      if (name !== null && promise !== null) bindings.push({ receiver: `this.${name}`, type: promise, resolution: 'field_type', promise, isStatic: isStaticMember(member) });
    } else if (mt === 'method_definition' && member.childForFieldName('name')?.text === 'constructor') {
      const params = member.childForFieldName('parameters');
      if (params !== null) {
        for (const param of nodeNamedChildren(params)) {
          if (!nodeChildren(param).some((child) => PARAMETER_PROPERTY_MARKS.has(nodeType(child)))) continue;
          const name = findChildByType(param, 'identifier')?.text ?? null;
          const type = annotationTypeName(param);
          if (name !== null && type !== null) bindings.push({ receiver: `this.${name}`, type, resolution: 'field_type' });
          const element = elementTypeOf(findChildByType(param, 'type_annotation'));
          if (name !== null && element !== null) bindings.push({ receiver: `this.${name}`, type: element, resolution: 'field_type', element });
          const promise = promiseValueOf(findChildByType(param, 'type_annotation'));
          if (name !== null && promise !== null) bindings.push({ receiver: `this.${name}`, type: promise, resolution: 'field_type', promise });
        }
      }
    }
  }
  return bindings;
}

/** Whether a parameter is the `this` parameter. One that is only defaulted to `this` is not. */
function isThisParameter(param: SyntaxNode): boolean {
  const pattern = param.childForFieldName('pattern');
  return pattern !== null && nodeType(pattern) === 'this';
}

/** The type the `this` parameter is annotated with, or null when there is none. */
function thisParameterType(paramsNode: SyntaxNode | null): SyntaxNode | null {
  const param = paramsNode === null ? undefined : nodeNamedChildren(paramsNode).find(isThisParameter);
  const annotation = param === undefined ? null : findChildByType(param, 'type_annotation');
  return annotation === null ? null : typesIn(annotation)[0] ?? null;
}

/** The types written directly in a node. A comment among them is not one. */
function typesIn(node: SyntaxNode): SyntaxNode[] {
  return nodeNamedChildren(node).filter((child) => nodeType(child) !== 'comment');
}

/**
 * The members of `A | B | C` or `A & B & C`, which the grammar nests two at a
 * time. `(A | B) | C` is the same union, so a member in parentheses of the same
 * kind is read through (D223); `(A | B) & C` keeps its union as one member.
 */
function membersOf(type: SyntaxNode): SyntaxNode[] {
  return typesIn(type).flatMap((member) => {
    const inner = unparenthesized(member);
    return nodeType(inner) === nodeType(type) ? membersOf(inner) : [member];
  });
}

/** `type` with any parentheses around it taken off. */
function unparenthesized(type: SyntaxNode): SyntaxNode {
  const [inner] = nodeType(type) === 'parenthesized_type' ? typesIn(type) : [];
  return inner === undefined ? type : unparenthesized(inner);
}

/** The members a value has: those of an instance of the class called `name`, or the class's statics. */
interface ClassSide {
  readonly name: string;
  readonly side: 'instance' | 'static';
}

/** `Wrapper<X, …>` has the members `X` has, or some of them, as far as a call on it goes. */
const SAME_MEMBERS_WRAPPERS = new Set(['Readonly', 'Required', 'Partial', 'NonNullable', 'Pick', 'Omit']);

/**
 * The class a type names and the side of it, or null when the type is not one
 * class: `X` and `Readonly<X>` are an instance, `typeof X` is the class,
 * `InstanceType<typeof X>` an instance again, a type parameter is what it is
 * constrained to, and the `this` type is `own`. `Holder<X>` is a `Holder`.
 * `X | undefined` is `X`. An intersection is read by its first member that
 * names a class, which is where the compiler reads a method two of them
 * declare; `Record<…>` names none, having no method. A union of two, an object type and a constructor type are no one
 * class.
 *
 * With `readsConstraint` off a type parameter is no class at all. That is for
 * a member's type, read from outside the declaration: there the parameter is
 * whatever the use site gave it, and its constraint only where it was written.
 *
 * Each name is read where it is written: a wrapper the file declares or
 * imports under that name is not the library's, and the name after `typeof`
 * is not the class when a parameter around it has the name.
 */
function classSideOf(type: SyntaxNode, own: ClassSide | null, depth = 0, readsConstraint = true): ClassSide | null {
  // `T extends U, U extends T` does not compile, and must not loop here.
  if (depth > 8) return null;
  const read = (inner: SyntaxNode | undefined): ClassSide | null => (inner === undefined ? null : classSideOf(inner, own, depth + 1, readsConstraint));
  const t = nodeType(type);
  if (t === 'this_type') return own;
  if (t === 'parenthesized_type') return read(typesIn(type)[0]);
  if (t === 'type_query') {
    const named = typesIn(type)[0];
    return named !== undefined && nodeType(named) === 'identifier' && !isParameterAround(type, named.text) ? { name: named.text, side: 'static' } : null;
  }
  if (t === 'intersection_type') {
    // A union among the members is passed over, as a member that names no
    // class is: the one read is the first that names a single class. An
    // object type written out before it is not passed over when it names a
    // member: one both declare is the first one's, which has no row (D182).
    // `{ new (): T } & typeof X` names none, and is read as before.
    const namesAMember = (member: SyntaxNode): boolean =>
      nodeType(member) === 'object_type' && nodeNamedChildren(member).some((m) => nodeType(m) === 'property_signature' || nodeType(m) === 'method_signature');
    const parts = membersOf(type);
    for (const [at, member] of parts.entries()) {
      if (namesAMember(member)) return null;
      const side = read(member);
      if (side !== null && !side.name.includes(UNION_SEPARATOR)) {
        // The class is right for the members only it declares. `Omit`/`Pick`
        // of it may have dropped the member read, for a part after it to
        // supply, and a part after it may type one as `any` or `never`
        // (D187). Which member is read is not known here, so the type is
        // read as no class. A part that types one as another class gives an
        // intersection of the two, where the compiler takes the first
        // class's method, as it does for a method both declare (D182).
        const later = parts.slice(at + 1);
        return later.some(typesAMemberAsNothing) || (later.length > 0 && dropsMembers(member)) ? null : side;
      }
      // Read from outside the declaration, a member that names no class may
      // be a type parameter or `this`, which is then whatever the use site
      // has and comes first (D184).
      if (!readsConstraint) return null;
    }
    return null;
  }
  if (t === 'union_type') {
    const present = membersOf(type).filter((member) => !(nodeType(member) === 'literal_type' && (member.text === 'undefined' || member.text === 'null')));
    if (present.length === 1) return read(present[0]);
    // A union of instances is every one of them: the names, for a call that
    // has an edge only when all of them lead to one declaration.
    const sides = present.map(read);
    const names = new Set<string>();
    for (const side of sides) {
      if (side === null || side.side !== 'instance') return null;
      for (const name of side.name.split(UNION_SEPARATOR)) names.add(name);
    }
    return { name: [...names].join(UNION_SEPARATOR), side: 'instance' };
  }
  if (t === 'nested_type_identifier') {
    const qualified = namespaceQualifiedName(type);
    return qualified === null ? null : { name: qualified, side: 'instance' };
  }
  if (t === 'type_identifier') {
    const typeParameter = typeParameterAround(type, type.text);
    if (typeParameter === null) return { name: type.text, side: 'instance' };
    const constraint = typeParameter.childForFieldName('constraint');
    return constraint === null || !readsConstraint ? null : read(typesIn(constraint)[0]);
  }
  if (t === 'generic_type') {
    const name = type.childForFieldName('name');
    const typeArguments = type.childForFieldName('type_arguments');
    if (name === null || (nodeType(name) !== 'type_identifier' && nodeType(name) !== 'nested_type_identifier')) return null;
    const first = typeArguments === null ? undefined : typesIn(typeArguments)[0];
    const isTheLibrarys = typeParameterAround(name, name.text) === null && !isTypeNameOfFile(name, name.text);
    if (isTheLibrarys && name.text === 'Record') return null;
    if (isTheLibrarys && SAME_MEMBERS_WRAPPERS.has(name.text)) return read(first);
    if (isTheLibrarys && name.text === 'InstanceType') {
      const made = read(first);
      return made !== null && made.side === 'static' ? { name: made.name, side: 'instance' } : null;
    }
    return read(name);
  }
  return null;
}

/** Whether a function around `at` has a parameter called `name`. */
function isParameterAround(at: SyntaxNode, name: string): boolean {
  for (let node = at.parent; node !== null; node = node.parent) {
    if (NESTED_FUNCTION_TYPES.has(nodeType(node)) && declaredParamNames(node).has(name)) return true;
  }
  return false;
}

/**
 * Whether the file of `at` imports `name` or declares a type of that name at
 * top level, exported or not, `declare`d or not. A module's path is not a
 * name, and a function is not a type.
 */
function isTypeNameOfFile(at: SyntaxNode, name: string): boolean {
  let root = at;
  while (root.parent !== null) root = root.parent;
  return nodeNamedChildren(root).some((statement) => {
    const t = nodeType(statement);
    if (t === 'import_statement') return (findChildByType(statement, 'import_clause')?.text ?? '').split(/[^\w$]+/).includes(name);
    // `import X = a.B`
    if (t === 'import_alias') return findChildByType(statement, 'identifier')?.text === name;
    const exported = t === 'export_statement' ? statement.childForFieldName('declaration') : statement;
    const declaration = exported !== null && nodeType(exported) === 'ambient_declaration' ? nodeNamedChildren(exported)[0] ?? null : exported;
    return declaration !== null && LOCAL_TYPE_DECLARATION_TYPES.has(nodeType(declaration)) && declaration.childForFieldName('name')?.text === name;
  });
}

/**
 * The type parameter called `name` that the code at `at` is in the reach of,
 * or null. A decorator is outside what it is on: one on a class is not in the
 * reach of the class's type parameters, nor one on a parameter of its
 * function's. A member's decorator is inside the class.
 */
function typeParameterAround(at: SyntaxNode, name: string): SyntaxNode | null {
  let outside: SyntaxNode | null = null;
  for (let node = at.parent, below = at; node !== null; below = node, node = node.parent) {
    if (nodeType(below) === 'decorator') {
      // On a parameter, the function is two up: the parameter list is between.
      outside = NESTED_CLASS_TYPES.has(nodeType(node)) ? node : PARAMETER_TYPES.has(nodeType(node)) ? node.parent?.parent ?? null : null;
    }
    if (outside !== null && node.id === outside.id) continue;
    const list = node.childForFieldName('type_parameters');
    const found = list === null ? undefined : nodeNamedChildren(list).find((p) => p.childForFieldName('name')?.text === name);
    if (found !== undefined) return found;
  }
  return null;
}

const PARAMETER_TYPES = new Set(['required_parameter', 'optional_parameter']);
const LOCAL_TYPE_DECLARATION_TYPES = new Set([
  'class_declaration', 'abstract_class_declaration', 'interface_declaration', 'type_alias_declaration', 'enum_declaration',
]);

/**
 * Whether a block around `at` declares a type called `name`. A type is
 * visible in the whole of its block, before its declaration too.
 */
function isDeclaredInABlock(at: SyntaxNode, name: string): boolean {
  for (let node = at.parent; node !== null; node = node.parent) {
    if (!BLOCK_SCOPE_TYPES.has(nodeType(node))) continue;
    // A `case` is not a block of its own: its statements are the switch's.
    const statements = nodeNamedChildren(node).flatMap((child) => (nodeType(child) === 'switch_case' || nodeType(child) === 'switch_default' ? nodeNamedChildren(child) : [child]));
    if (statements.some((child) => LOCAL_TYPE_DECLARATION_TYPES.has(nodeType(child)) && child.childForFieldName('name')?.text === name)) return true;
  }
  return false;
}

/** Annotated parameters → bare-name receiver bindings. A parameter property is a parameter too. */
function collectParamBindings(paramsNode: SyntaxNode): ReceiverBinding[] {
  const bindings: ReceiverBinding[] = [];
  for (const param of nodeNamedChildren(paramsNode)) {
    const pt = nodeType(param);
    if (pt !== 'required_parameter' && pt !== 'optional_parameter') continue;
    // A `this` parameter is not here: `emitCallEdges` reads its type whole.
    const name = isThisParameter(param) ? null : findChildByType(param, 'identifier')?.text ?? null;
    const type = annotationTypeName(param);
    if (name !== null && type !== null) bindings.push({ receiver: name, type, resolution: 'parameter_type' });
    // `xs: Foo[]` also says what `xs[i]` and a for-of over `xs` are.
    const element = elementTypeOf(findChildByType(param, 'type_annotation'));
    if (name !== null && element !== null) bindings.push({ receiver: name, type: element, resolution: 'parameter_type', element });
    // `p: Promise<Foo>` says what `p.then((x) => …)` is given.
    const promise = promiseValueOf(findChildByType(param, 'type_annotation'));
    if (name !== null && promise !== null) bindings.push({ receiver: name, type: promise, resolution: 'parameter_type', promise });
  }
  return bindings;
}

/** A name declared inside a function, with the part of the function it is visible in. */
interface LocalDeclaration {
  readonly name: string;
  /** The node the name is visible in: a block, a loop, a `catch`, or a function. */
  readonly scope: SyntaxNode;
  /** A parameter of a function nested in the scope. `CallSite.nestedParams` holds its type. */
  readonly isNestedParam: boolean;
  /** `= new X()` when that is the whole initializer, and null for anything else. */
  readonly constructed: Construction | null;
  /** What the name is in its module, when it is destructured from `await import()`. */
  readonly imported: ImportBinding | null;
  /** What a `const` was set from, when its pattern says which member of that it is. */
  readonly from?: LocalSource;
}

/** The expression a constant was set from, and the members of it the name was destructured by. */
interface LocalSource {
  readonly value: SyntaxNode;
  readonly path: readonly string[];
  /**
   * The value is written inside a function or class whose `this` is its own,
   * not the scope's. `this` in it is that one's, and says nothing about the
   * class the scope is a method of (R-20).
   */
  readonly ownThis: boolean;
  /** The name is one element of the array `value` (`for (const x of xs)`, R-27). */
  readonly element?: true;
}

/** The declared type of a destructured parameter, and the members of it a name was destructured by. */
interface ParameterSource {
  readonly type: string;
  readonly path: readonly string[];
}

/** `new X()`: the name written, and the expression, which is where the name is read. */
interface Construction {
  readonly className: string;
  readonly at: SyntaxNode;
  /** `new ns.X()`: the local name an `import * as` bound, which places `X` (R-24). */
  readonly qualifier?: string;
}

/** The names a declaration's own code can declare over the file's. */
interface ScopeNames {
  /** Every declaration in the body, nested functions included. */
  readonly declarations: readonly LocalDeclaration[];
  /** The declaration's own parameters, visible in all of it. */
  readonly ownParams: ReadonlySet<string>;
  /** Those of them destructured from a parameter annotated with one type. */
  readonly paramSources: ReadonlyMap<string, ParameterSource>;
  /**
   * The call each field of the class around was set from, for the fields of
   * the side `this` is here that say no type and are set from a call. Absent
   * outside a class and where a `this` parameter says `this` is another type.
   */
  readonly fieldSources?: ReadonlyMap<string, SyntaxNode>;
  /** The parameters of the declaration annotated with an object type written out, by name. */
  readonly paramLiterals: ReadonlyMap<string, SyntaxNode>;
  /**
   * The fields of the side `this` is here that the class annotates with an
   * object type written out. Absent where `fieldSources` is: outside a class,
   * and where a `this` parameter says `this` is another type.
   */
  readonly fieldLiterals?: ReadonlyMap<string, SyntaxNode>;
  /** The scope is a static member's: `this` in it is the class. */
  readonly isStaticScope: boolean;
}

/** What a member of an object type written out in an annotation is: another object type written out, or a type that is named. */
type LiteralMember = { readonly literal: SyntaxNode } | { readonly named: string };

/**
 * The members of an object type written out that say what they are (`{ a: Uri }`,
 * `{ a?: Uri }`, `{ readonly a: { b: Uri } }`). A name written twice in the
 * type, or once as a property and once as a method, has none: which it is, is
 * not said. A method, an index signature and a member whose annotation names
 * no one type (a union, an array, a type parameter, an intersection, `Promise<…>`,
 * `this`) have none either; a walk that reaches one stops.
 */
function literalMembersOf(objectType: SyntaxNode): Map<string, LiteralMember> {
  const written = new Map<string, number>();
  for (const member of nodeNamedChildren(objectType)) {
    const name = member.childForFieldName('name');
    const spelled = name === null ? null : fieldNameOf(name);
    if (spelled !== null) written.set(spelled, (written.get(spelled) ?? 0) + 1);
  }
  const members = new Map<string, LiteralMember>();
  for (const member of nodeNamedChildren(objectType)) {
    const name = member.childForFieldName('name');
    if (nodeType(member) !== 'property_signature' || name === null || !WRITTEN_MEMBER_NAMES.has(nodeType(name)) || written.get(name.text) !== 1) continue;
    const annotation = findChildByType(member, 'type_annotation');
    const first = annotation === null ? undefined : typesIn(annotation)[0];
    if (first !== undefined && nodeType(first) === 'object_type') {
      members.set(name.text, { literal: first });
      continue;
    }
    // Awaiting what a `Promise<X>` member holds is not reading `X` off the member.
    const type = declaredTypeIn(annotation);
    if (type !== null && type.name !== null && !type.awaited && type.more.length === 0) members.set(name.text, { named: type.name });
  }
  return members;
}

/** The object type each parameter annotated with one is annotated with, by the parameter's name. */
function parameterLiterals(paramsNode: SyntaxNode | null): Map<string, SyntaxNode> {
  const literals = new Map<string, SyntaxNode>();
  if (paramsNode === null || nodeType(paramsNode) === 'identifier') return literals;
  for (const param of nodeNamedChildren(paramsNode)) {
    if (!PARAMETER_TYPES.has(nodeType(param))) continue;
    const pattern = param.childForFieldName('pattern');
    const annotation = findChildByType(param, 'type_annotation');
    const written = annotation === null ? undefined : typesIn(annotation)[0];
    if (pattern === null || nodeType(pattern) !== 'identifier' || written === undefined || nodeType(written) !== 'object_type') continue;
    literals.set(pattern.text, written);
  }
  return literals;
}

/** A field of a class annotated with an object type written out. */
interface FieldLiteral {
  readonly name: string;
  readonly literal: SyntaxNode;
  readonly isStatic: boolean;
}

/**
 * The fields of a class body annotated with an object type written out, and
 * the constructor parameter properties that are. A name the body declares
 * twice on one side is left out: which declaration the compiler reads is not
 * decided here.
 */
function collectFieldLiterals(classBody: SyntaxNode): FieldLiteral[] {
  const declared: { readonly name: string; readonly isStatic: boolean; readonly literal: SyntaxNode | null }[] = [];
  const literalOf = (node: SyntaxNode): SyntaxNode | null => {
    const annotation = findChildByType(node, 'type_annotation');
    const written = annotation === null ? undefined : typesIn(annotation)[0];
    return written !== undefined && nodeType(written) === 'object_type' ? written : null;
  };
  for (const member of nodeNamedChildren(classBody)) {
    const mt = nodeType(member);
    const name = member.childForFieldName('name');
    if (mt === 'public_field_definition' && name !== null && WRITTEN_MEMBER_NAMES.has(nodeType(name))) {
      declared.push({ name: name.text, isStatic: isStaticMember(member), literal: literalOf(member) });
    } else if (mt === 'method_definition' && name?.text === 'constructor') {
      const params = member.childForFieldName('parameters');
      for (const param of params === null ? [] : nodeNamedChildren(params)) {
        const property = findChildByType(param, 'identifier');
        if (property !== null && nodeChildren(param).some((child) => PARAMETER_PROPERTY_MARKS.has(nodeType(child)))) declared.push({ name: property.text, isStatic: false, literal: literalOf(param) });
      }
    }
  }
  const sideOf = (each: { readonly name: string; readonly isStatic: boolean }): string => `${String(each.isStatic)} ${each.name}`;
  const counts = new Map<string, number>();
  for (const each of declared) counts.set(sideOf(each), (counts.get(sideOf(each)) ?? 0) + 1);
  const literals: FieldLiteral[] = [];
  for (const each of declared) {
    if (each.literal !== null && counts.get(sideOf(each)) === 1) literals.push({ name: each.name, literal: each.literal, isStatic: each.isStatic });
  }
  return literals;
}

/** The object type a chain starts at, and the rule that reads the named type it ends in. */
interface LiteralRoot {
  readonly literal: SyntaxNode;
  /** The steps of the chain that are read from the literal, and then from the type it ends in. */
  readonly steps: readonly ParsedStep[];
  readonly resolution: 'parameter_type' | 'field_type';
}

/**
 * The object type written out that the receiver of a chain is annotated with:
 * a parameter of the scope (`o.a.m()`), or a field of the class (`this.a.b.m()`).
 * Null for any other receiver, and where the name is another declaration's
 * at the call: a local or a nested function's parameter of the name.
 */
function literalRootOf(site: CallSite, parsed: ParsedCallee, through: readonly ParsedStep[], names: ScopeNames): LiteralRoot | null {
  const { receiver } = parsed;
  if (receiver === null || parsed.returned === true) return null;
  if (receiver === 'this') {
    const [field, ...steps] = through;
    const literal = field === undefined || site.ownThis || field.called === true || field.awaited === true ? undefined : names.fieldLiterals?.get(field.member);
    return literal === undefined ? null : { literal, steps, resolution: 'field_type' };
  }
  if (receiver.includes('.') || site.nestedParams.has(receiver) || visibleDeclaration(names.declarations, receiver, site.call) !== null) return null;
  const literal = names.paramLiterals.get(receiver);
  return literal === undefined ? null : { literal, steps: through, resolution: 'parameter_type' };
}

/**
 * `method` called on the member a chain ends at, where the chain begins in an
 * object type written out: the named type of the last member read from the
 * literals is the receiver, and the steps after it are a chain on it.
 * Null when a step is called or awaited, names a member the literal does not
 * say the type of, or leaves the literal without reaching a named type.
 */
function resolveThroughLiteral(env: LocalTypeEnvironment, site: CallSite, method: string, root: LiteralRoot, names: ScopeNames, depth: number): ResolvedCall | null {
  let literal = root.literal;
  for (const [at, step] of root.steps.entries()) {
    if (step.called === true || step.awaited === true) return null;
    const member = literalMembersOf(literal).get(step.member);
    if (member === undefined) return null;
    if ('literal' in member) {
      literal = member.literal;
      continue;
    }
    const rest = root.steps.slice(at + 1).map((later) => withArgumentsRead(env, site, later, names, depth));
    return { callee: `${member.named}.${method}`, resolution: root.resolution, ...(rest.length === 0 ? {} : { through: rest }) };
  }
  return null;
}

/** A field with no annotation whose initializer is a call, which is then what the field is. */
interface FieldSource {
  readonly name: string;
  readonly value: SyntaxNode;
  readonly isStatic: boolean;
}

/** The fields of a class body that say no type and are set from a call (`private readonly a = this.make(new X())`). */
function collectFieldSources(classBody: SyntaxNode): FieldSource[] {
  const sources: FieldSource[] = [];
  for (const member of nodeNamedChildren(classBody)) {
    if (nodeType(member) !== 'public_field_definition' || findChildByType(member, 'type_annotation') !== null) continue;
    const name = member.childForFieldName('name');
    const value = member.childForFieldName('value');
    if (name === null || value === null || nodeType(unwrapValue(value)) !== 'call_expression') continue;
    sources.push({ name: name.text, value, isStatic: isStaticMember(member) });
  }
  return sources;
}

/**
 * Each name an object pattern binds, with the members read to reach it
 * (`{ a: { b } }` binds `b` by `a`, `b`). A name with a default, a rest, an
 * element of an array and a name under a computed key are left out: what
 * such a name holds is not a member read by name.
 */
function memberPathsBoundBy(pattern: SyntaxNode): Map<string, readonly string[]> {
  const bound = new Map<string, readonly string[]>();
  const visit = (node: SyntaxNode, path: readonly string[]): void => {
    const t = nodeType(node);
    if (t === 'identifier') bound.set(node.text, path);
    else if (t === 'shorthand_property_identifier_pattern') bound.set(node.text, [...path, node.text]);
    else if (t === 'object_pattern') for (const child of nodeNamedChildren(node)) visit(child, path);
    else if (t === 'pair_pattern') {
      const key = node.childForFieldName('key');
      const value = node.childForFieldName('value');
      if (key !== null && value !== null && nodeType(key) === 'property_identifier') visit(value, [...path, key.text]);
    }
  };
  visit(pattern, []);
  return bound;
}

/** The names destructured from a parameter that is annotated with one type. */
function parameterSources(paramsNode: SyntaxNode | null): Map<string, ParameterSource> {
  const sources = new Map<string, ParameterSource>();
  if (paramsNode === null || nodeType(paramsNode) === 'identifier') return sources;
  for (const param of nodeNamedChildren(paramsNode)) {
    const pattern = param.childForFieldName('pattern');
    // An intersection is not read: a later part of it may type the member again.
    const annotation = findChildByType(param, 'type_annotation');
    const written = annotation === null ? undefined : typesIn(annotation)[0];
    if (pattern === null || nodeType(pattern) !== 'object_pattern' || written === undefined || nodeType(written) === 'intersection_type') continue;
    const type = annotationTypeName(param);
    if (type === null) continue;
    for (const [name, path] of memberPathsBoundBy(pattern)) sources.set(name, { type, path });
  }
  return sources;
}

/** The names of a parameter list; `x => ...` hands in its one bare identifier in place of a list. */
function ownParamNames(paramsNode: SyntaxNode | null): Set<string> {
  if (paramsNode === null) return new Set();
  if (nodeType(paramsNode) === 'identifier') return new Set([paramsNode.text]);
  return new Set(paramsIn(paramsNode).keys());
}

/**
 * `params` with the name a function expression gives itself
 * (`const a = function f() {}`), which hides an import or a class of the
 * name inside it as a parameter does (D201).
 */
function withOwnName(params: Set<string>, bodyNode: SyntaxNode): Set<string> {
  const fn = bodyNode.parent;
  const ownName = fn !== null && FUNCTION_EXPRESSION_TYPES.has(nodeType(fn)) ? fn.childForFieldName('name')?.text : undefined;
  return ownName === undefined ? params : new Set([...params, ownName]);
}

/** The names exported by the other blocks of the namespace `block` is one of. One in another file is not seen. */
function exportedByOtherBlocks(block: SyntaxNode): readonly string[] {
  const name = block.childForFieldName('name')?.text;
  let statement = block;
  while (statement.parent !== null && NAMESPACE_WRAPPERS.has(nodeType(statement.parent))) statement = statement.parent;
  return nodeNamedChildren(statement.parent ?? statement)
    .map((sibling) => {
      let inner = sibling;
      for (let held = nodeNamedChildren(inner)[0]; held !== undefined && NAMESPACE_WRAPPERS.has(nodeType(inner)); held = nodeNamedChildren(inner)[0]) inner = held;
      return inner;
    })
    .filter((sibling) => (nodeType(sibling) === 'internal_module' || nodeType(sibling) === 'module') && sibling !== block && sibling.childForFieldName('name')?.text === name)
    .flatMap((sibling) => nodeNamedChildren(sibling.childForFieldName('body') ?? sibling))
    .filter((child) => nodeType(child) === 'export_statement')
    .flatMap((child) => {
      const declared = getWrappedDeclaration(child);
      return declared === null ? [] : declaredNames(declared);
    });
}

const NAMESPACE_WRAPPERS: ReadonlySet<string> = new Set(['export_statement', 'expression_statement', 'ambient_declaration']);

/** The nodes that bound a `let`, a `const`, a function or a class declared directly in them. */
const BLOCK_SCOPE_TYPES = new Set(['statement_block', 'switch_body', 'for_statement', 'for_in_statement', 'catch_clause']);

/**
 * Every name declared in a function body, nested functions included, each
 * with the node it is visible in. A `var` is visible in the whole function
 * that declares it; anything else in its block. Nested classes are entered
 * as `collectCallSites` enters them (L3), and the name of a class expression
 * is visible in the class only.
 */
function localDeclarations(bodyNode: SyntaxNode): LocalDeclaration[] {
  const found: LocalDeclaration[] = [];
  const declare = (
    pattern: SyntaxNode | null,
    scope: SyntaxNode,
    constructed: Construction | null = null,
    imported: ReadonlyMap<string, ImportBinding> = new Map(),
    value: SyntaxNode | null = null,
    ownThis = false,
    element = false,
  ): void => {
    if (pattern === null) return;
    const paths = value === null ? null : memberPathsBoundBy(pattern);
    for (const name of namesBoundBy(pattern)) {
      const path = paths?.get(name);
      const from = value === null || path === undefined ? {} : { from: { value, path, ownThis, ...(element ? { element: true as const } : {}) } };
      found.push({ name, scope, isNestedParam: false, constructed, imported: imported.get(name) ?? null, ...from });
    }
  };
  const visit = (node: SyntaxNode, block: SyntaxNode, fn: SyntaxNode, ownThis: boolean): void => {
    const t = nodeType(node);
    if (NAMED_LOCAL_DECLARATION_TYPES.has(t)) {
      // A class's name is a type identifier, which no binding pattern holds.
      const name = node.childForFieldName('name')?.text;
      if (name !== undefined) found.push({ name, scope: block, isNestedParam: false, constructed: null, imported: null });
    }
    // `const K = class Named {}` binds `Named` inside the class, as a function expression's name is.
    if (t === 'class') {
      const ownName = node.childForFieldName('name')?.text;
      if (ownName !== undefined) found.push({ name: ownName, scope: node, isNestedParam: true, constructed: null, imported: null });
    }

    let innerBlock = block;
    let innerFn = fn;
    // A function that is not an arrow has a `this` of its own, and a class in
    // the body has the class's: what a declaration writes as `this` there is
    // not the enclosing method's (R-20).
    let innerOwnThis = ownThis;
    if (NESTED_CLASS_TYPES.has(t)) {
      innerOwnThis = true;
    } else if (NESTED_FUNCTION_TYPES.has(t)) {
      innerOwnThis = ownThis || t !== 'arrow_function';
      for (const name of declaredParams(node).keys()) found.push({ name, scope: node, isNestedParam: true, constructed: null, imported: null });
      // `function f() {}` as an expression binds `f` inside itself only, as a
      // parameter would (D163).
      const ownName = FUNCTION_EXPRESSION_TYPES.has(t) ? node.childForFieldName('name')?.text : undefined;
      if (ownName !== undefined) found.push({ name: ownName, scope: node, isNestedParam: true, constructed: null, imported: null });
      innerBlock = node;
      innerFn = node;
    } else if (BLOCK_SCOPE_TYPES.has(t)) {
      innerBlock = node;
    }

    // `for (const x of xs)` binds one element of what `xs` is, when the array's
    // element type is written on it (R-27). `for (… in …)` binds a key, which
    // says nothing, and a `var` may outlive the loop.
    if (t === 'for_in_statement') {
      const kind = node.childForFieldName('kind')?.text;
      const left = node.childForFieldName('left');
      const right = node.childForFieldName('right');
      const isOf = nodeChildren(node).some((child) => nodeType(child) === 'of');
      const bindsAnElement = isOf && (kind === 'const' || kind === 'let') && left !== null && nodeType(left) === 'identifier' && right !== null;
      if (bindsAnElement) declare(left, node, null, new Map(), right, ownThis, true);
      else declare(left, kind === 'var' ? fn : node);
    }
    if (t === 'internal_module' || t === 'module') {
      const body = node.childForFieldName('body');
      // What another block of the namespace exports is in scope in this one (D372).
      if (body !== null) for (const name of exportedByOtherBlocks(node)) found.push({ name, scope: body, isNestedParam: false, constructed: null, imported: null });
    }
    if (t === 'catch_clause') declare(node.childForFieldName('parameter'), node);
    // The grammar has no `using` declaration, and reads `using x = v` as an
    // assignment with the keyword in it. It declares `x` in its block (D191).
    if (t === 'assignment_expression' && nodeChildren(node).some((child) => nodeType(child) === 'using')) declare(node.childForFieldName('left'), block);
    if (t === 'variable_declaration' || t === 'lexical_declaration') {
      const scope = t === 'variable_declaration' ? fn : block;
      for (const declarator of nodeNamedChildren(node)) {
        if (nodeType(declarator) !== 'variable_declarator') continue;
        const pattern = declarator.childForFieldName('name');
        const isOneName = pattern !== null && nodeType(pattern) === 'identifier';
        const imported = new Map(destructuredFromDynamicImport(declarator).map(({ local, binding }) => [local, binding]));
        // Only a `const` is what it was set from wherever it is read, and one
        // with an annotation has the type that says, not its value's.
        const isConst = t === 'lexical_declaration' && nodeChildren(node).some((child) => nodeType(child) === 'const');
        const value = declarator.childForFieldName('value');
        const readAsValue = isConst && declarator.childForFieldName('type') === null && !isTypedByAComment(node) && (value === null || !isTypedByAComment(value));
        declare(pattern, scope, isOneName ? constructionIn(value) : null, imported, readAsValue ? value : null, ownThis);
      }
    }
    for (const child of nodeNamedChildren(node)) visit(child, innerBlock, innerFn, innerOwnThis);
  };
  visit(bodyNode, bodyNode, bodyNode, false);
  return found;
}

/** `new X()` as a construction, and `new ns.X()` as one placed by that namespace import. */
function constructionIn(value: SyntaxNode | null): Construction | null {
  if (value === null || nodeType(value) !== 'new_expression') return null;
  const ctor = value.childForFieldName('constructor') ?? nodeNamedChildren(value)[0] ?? null;
  if (ctor === null) return null;
  if (nodeType(ctor) === 'identifier') return { className: ctor.text, at: value };
  // `new ns.X()`: a class named through a namespace import, which is a class of
  // the module and not of this file (R-24).
  const object = ctor.childForFieldName('object');
  const property = ctor.childForFieldName('property');
  if (nodeType(ctor) === 'member_expression' && object !== null && property !== null && nodeType(object) === 'identifier' && WRITTEN_MEMBER_NAMES.has(nodeType(property))) {
    return { className: property.text, at: value, qualifier: object.text };
  }
  return null;
}

/**
 * The declaration of `name` that code at `at` sees: the one whose scope is
 * the smallest around `at`. Null when none of them is around it. Two in one
 * scope that disagree (`var` written twice) are read as a name of no known
 * class and no module.
 */
function visibleDeclaration(declarations: readonly LocalDeclaration[], name: string, at: SyntaxNode): LocalDeclaration | null {
  const around = declarations.filter(
    ({ name: declared, scope }) => declared === name && scope.startIndex <= at.startIndex && at.endIndex <= scope.endIndex,
  );
  const sizeOf = (declaration: LocalDeclaration): number => declaration.scope.endIndex - declaration.scope.startIndex;
  const smallest = Math.min(...around.map(sizeOf));
  const nearest = around.filter((declaration) => sizeOf(declaration) === smallest);
  const first = nearest[0];
  if (first === undefined) return null;
  const agree = nearest.every(
    (declaration) =>
      declaration.constructed?.className === first.constructed?.className &&
      declaration.imported?.module === first.imported?.module &&
      declaration.imported?.exported === first.imported?.exported,
  );
  return agree ? first : { name: first.name, scope: first.scope, isNestedParam: first.isNestedParam, constructed: null, imported: null };
}

// ---------------------------------------------------------------------------
// A receiver tested before a call. A call on a receiver declared with a union
// can have an edge to each member's declaration only where the compiler still
// takes the receiver for the whole union. What narrows it is read from the
// syntax. The rule began as rule C2 of
// adr/proposals/checker-widening/spikes/s23-union-receivers (`narrowing.mjs`),
// which caught each of vscode's 59 narrowed sites, and was widened after a
// review found forms it did not see (D198): a comparison outside a condition,
// a property or a call's answer kept in a constant, a call the receiver is
// given to (it may assert the type), and a test outside a function expression
// the call is in. It errs towards calling a receiver tested: what is lost is
// an edge, and what is avoided is an edge the compiler has ruled out.
// ---------------------------------------------------------------------------

/**
 * A function of any kind. A test narrows the calls after it in its own
 * function and in the functions written inside that one, and no others.
 */
const TEST_SCOPE_TYPES: ReadonlySet<string> = new Set([
  'arrow_function', 'function_declaration', 'function_expression', 'generator_function', 'generator_function_declaration',
  'method_definition',
]);
const LOGICAL_OPERATORS: ReadonlySet<string> = new Set(['&&', '||', '??']);
const EQUALITY_OPERATORS: ReadonlySet<string> = new Set(['===', '!==', '==', '!=']);
const CONDITION_STATEMENT_TYPES: ReadonlySet<string> = new Set(['if_statement', 'while_statement', 'do_statement', 'for_statement']);
/** What a receiver can be written as. Nothing else is kept, so a long condition is not copied once for each of its parts. */
const RECEIVER_TYPES: ReadonlySet<string> = new Set(['identifier', 'this', 'member_expression', 'subscript_expression']);
const PATTERN_TYPES: ReadonlySet<string> = new Set(['object_pattern', 'array_pattern']);

/** What is tested in one function: the text of each expression, without space, to where the first test of it begins. */
type TestsOfScope = Map<string, number>;
/** The tests of a file, by the function they are written in. Kept for as long as the tree is. */
const testsByTree = new WeakMap<Tree, ReadonlyMap<string, TestsOfScope>>();

const withoutSpace = (node: SyntaxNode): string => node.text.replace(/\s+/g, '');
const operatorOf = (node: SyntaxNode): string => node.childForFieldName('operator')?.type ?? '';
const scopeKey = (node: SyntaxNode): string => `${String(node.startIndex)}:${String(node.endIndex)}:${nodeType(node)}`;
const isSameNode = (a: SyntaxNode | null, b: SyntaxNode): boolean =>
  a !== null && a.startIndex === b.startIndex && a.endIndex === b.endIndex && nodeType(a) === nodeType(b);

/** `node` without the brackets and `!` written around it. */
function unwrapped(node: SyntaxNode | null): SyntaxNode | null {
  let at = node;
  while (at !== null && (nodeType(at) === 'parenthesized_expression' || nodeType(at) === 'non_null_expression')) at = nodeNamedChildren(at)[0] ?? null;
  return at;
}

/** `node`, then what it reads through: `a.b!.c()` reads `a.b!.c`, `a.b!`, `a.b` and `a`. */
function readThrough(node: SyntaxNode): readonly SyntaxNode[] {
  const read: SyntaxNode[] = [];
  for (let at: SyntaxNode | null = node; at !== null;) {
    read.push(at);
    const t = nodeType(at);
    at = t === 'member_expression' || t === 'subscript_expression' ? at.childForFieldName('object')
      : t === 'non_null_expression' || t === 'parenthesized_expression' ? nodeNamedChildren(at)[0] ?? null
      : t === 'call_expression' ? at.childForFieldName('function')
      : null;
  }
  return read;
}

/**
 * Whether `node` is only asked if it is there: `if (x)`, `!x`, `x && …`,
 * `x === undefined`, `x == null`. That cannot tell one object member of a
 * union from another, so it is not a test.
 */
function isPresenceTest(node: SyntaxNode): boolean {
  let top = node;
  while (top.parent !== null && (nodeType(top.parent) === 'parenthesized_expression' || (nodeType(top.parent) === 'unary_expression' && operatorOf(top.parent) === '!'))) top = top.parent;
  const parent = top.parent;
  if (parent === null) return false;
  const t = nodeType(parent);
  if (t === 'if_statement' || t === 'while_statement' || t === 'ternary_expression') return true;
  if (t !== 'binary_expression') return false;
  const operator = operatorOf(parent);
  if (LOGICAL_OPERATORS.has(operator)) return true;
  if (!EQUALITY_OPERATORS.has(operator)) return false;
  const left = parent.childForFieldName('left');
  const other = isSameNode(left, top) ? parent.childForFieldName('right') : left;
  return other !== null && (other.text === 'null' || other.text === 'undefined');
}

/**
 * The tests of a file, by the function each is written in (the file itself
 * for those in none). One walk of the tree: each node is looked at once, and
 * told whether it is part of a condition by what is above it.
 */
function testsOfTree(root: SyntaxNode): ReadonlyMap<string, TestsOfScope> {
  const byScope = new Map<string, TestsOfScope>();
  const note = (tests: TestsOfScope, node: SyntaxNode, at: number): void => {
    if (!RECEIVER_TYPES.has(nodeType(node))) return;
    const text = withoutSpace(node);
    if ((tests.get(text) ?? Infinity) > at) tests.set(text, at);
  };
  const noteRead = (tests: TestsOfScope, node: SyntaxNode | null, at: number, from = 0): void => {
    if (node !== null) readThrough(node).slice(from).forEach((read) => { note(tests, read, at); });
  };
  // The condition of a statement is written in brackets that are the statement's.
  const bracketed = (node: SyntaxNode | null): SyntaxNode | null =>
    node !== null && nodeType(node) === 'parenthesized_expression' ? nodeNamedChildren(node)[0] ?? null : node;
  /** The parts of `node` that are a condition, each without the brackets that are the statement's. */
  const conditionsOf = (node: SyntaxNode, t: string): readonly (SyntaxNode | null)[] => {
    if (t === 'binary_expression') {
      const operator = operatorOf(node);
      if (LOGICAL_OPERATORS.has(operator)) return [node.childForFieldName('left')];
      // A comparison is a test wherever it is written: in a `case`, or kept in a constant an `if` reads later.
      if (EQUALITY_OPERATORS.has(operator)) return [node.childForFieldName('left'), node.childForFieldName('right')];
      return [];
    }
    if (t === 'ternary_expression') return [node.childForFieldName('condition')];
    if (CONDITION_STATEMENT_TYPES.has(t)) return [bracketed(node.childForFieldName('condition'))];
    if (t === 'switch_statement' || t === 'switch_case') return [bracketed(node.childForFieldName('value'))];
    return [];
  };
  // `condition` is where the condition this node is part of begins, or null.
  const visit = (node: SyntaxNode, tests: TestsOfScope, condition: number | null): void => {
    const t = nodeType(node);
    const at = node.startIndex;
    if (TEST_SCOPE_TYPES.has(t)) {
      const own: TestsOfScope = new Map();
      byScope.set(scopeKey(node), own);
      for (const child of nodeNamedChildren(node)) visit(child, own, null);
      return;
    }
    if (condition !== null) noteRead(tests, node, condition, isPresenceTest(node) ? 1 : 0);
    if (t === 'binary_expression') {
      const operator = operatorOf(node);
      if (operator === 'instanceof') noteRead(tests, node.childForFieldName('left'), at);
      if (operator === 'in') noteRead(tests, node.childForFieldName('right'), at);
    } else if (t === 'assignment_expression' || t === 'augmented_assignment_expression') {
      const left = node.childForFieldName('left');
      if (left !== null) note(tests, left, at);
    } else if (t === 'unary_expression' && operatorOf(node) === 'typeof') {
      noteRead(tests, node.childForFieldName('argument'), at);
    } else if (t === 'call_expression') {
      // A function given the receiver may assert its type, or answer whether it is of one.
      const given = node.childForFieldName('arguments');
      for (const argument of given === null ? [] : nodeNamedChildren(given)) {
        const value = unwrapped(argument);
        if (value !== null) note(tests, value, at);
      }
    } else if (t === 'variable_declarator') {
      // A constant set to a property of the receiver, or taken out of it by a
      // pattern: a test of the constant narrows the receiver.
      const name = node.childForFieldName('name');
      const value = unwrapped(node.childForFieldName('value'));
      if (name !== null && value !== null) {
        if (PATTERN_TYPES.has(nodeType(name))) noteRead(tests, value, at);
        else if (nodeType(value) === 'member_expression' || nodeType(value) === 'subscript_expression') noteRead(tests, value, at, 1);
      }
    }
    const conditions = conditionsOf(node, t);
    for (const child of nodeNamedChildren(node)) {
      const held = nodeType(child) === 'parenthesized_expression' ? nodeNamedChildren(child)[0] ?? child : child;
      if (conditions.some((c) => isSameNode(c, child))) visit(child, tests, at);
      else if (conditions.some((c) => isSameNode(c, held))) visit(held, tests, at);
      else visit(child, tests, condition);
    }
  };
  const ofFile: TestsOfScope = new Map();
  byScope.set(scopeKey(root), ofFile);
  visit(root, ofFile, null);
  return byScope;
}

/** Whether the receiver of `call`, as it is written, is tested or assigned to before the call. */
function isReceiverTested(call: SyntaxNode): boolean {
  const written = call.childForFieldName('function');
  const callee = written !== null && nodeType(written) === 'await_expression' ? nodeNamedChildren(written)[0] ?? null : written;
  const receiver = callee !== null && nodeType(callee) === 'member_expression' ? callee.childForFieldName('object') : null;
  if (receiver === null) return false;
  const byScope = testsByTree.get(call.tree) ?? testsOfTree(call.tree.rootNode);
  testsByTree.set(call.tree, byScope);
  const text = withoutSpace(receiver);
  for (let scope: SyntaxNode | null = call; scope !== null; scope = scope.parent) {
    if (scope.parent !== null && !TEST_SCOPE_TYPES.has(nodeType(scope))) continue;
    if ((byScope.get(scopeKey(scope))?.get(text) ?? Infinity) < call.startIndex) return true;
  }
  return false;
}

const TRANSPARENT_TO_A_CONDITION = new Set(['parenthesized_expression', 'unary_expression', 'await_expression', 'non_null_expression', 'as_expression']);
const CONDITION_PARENTS = new Set(['if_statement', 'while_statement', 'do_statement', 'for_statement', 'ternary_expression']);

/**
 * Whether a method was called on the receiver of `call`, as it is written,
 * earlier in the function, with its result used where it can decide something:
 * as a condition, a part of one (`&&`, `||`, `!`), or an argument. A method
 * that is a type predicate (`hasModel(): this is Active`) narrows the receiver
 * that way, to a type that may declare the method called later (s59).
 */
function isReceiverQueried(call: SyntaxNode): boolean {
  const written = call.childForFieldName('function');
  const callee = written !== null && nodeType(written) === 'await_expression' ? nodeNamedChildren(written)[0] ?? null : written;
  const receiver = callee !== null && nodeType(callee) === 'member_expression' ? callee.childForFieldName('object') : null;
  if (receiver === null) return false;
  const text = withoutSpace(receiver);
  let scope: SyntaxNode = call;
  while (scope.parent !== null && !NESTED_FUNCTION_TYPES.has(nodeType(scope))) scope = scope.parent;
  const visit = (node: SyntaxNode): boolean => {
    if (node.startIndex >= call.startIndex) return false;
    if (nodeType(node) === 'call_expression') {
      const fn = node.childForFieldName('function');
      const object = fn !== null && nodeType(fn) === 'member_expression' ? fn.childForFieldName('object') : null;
      if (object !== null && withoutSpace(object) === text && isUsedAsADecision(node)) return true;
    }
    return nodeNamedChildren(node).some(visit);
  };
  return visit(scope);
}

/** Whether the result of `call` is a condition, a part of one, or an argument. */
function isUsedAsADecision(call: SyntaxNode): boolean {
  let child: SyntaxNode = call;
  for (let node = call.parent; node !== null; child = node, node = node.parent) {
    const t = nodeType(node);
    if (t === 'arguments') return true;
    if (TRANSPARENT_TO_A_CONDITION.has(t)) continue;
    if (t === 'binary_expression') {
      const operator = node.childForFieldName('operator')?.text;
      if (operator === '&&' || operator === '||' || operator === '??') continue;
      return false;
    }
    if (t === 'ternary_expression') return node.childForFieldName('condition')?.id === child.id;
    return CONDITION_PARENTS.has(t) && node.childForFieldName('condition')?.id === child.id;
  }
  return false;
}

/** A call found in a scope, with what the functions nested around it change. */
interface CallSite {
  readonly call: SyntaxNode;
  /**
   * True inside a non-arrow function nested in the scope. Such a function has
   * its own `this`, so `this.m()` and `super.m()` there are not the enclosing
   * class's. Arrow functions inherit `this` and leave this false.
   */
  readonly ownThis: boolean;
  /**
   * Parameters declared by the nested functions around the call: name to its
   * annotated type, or null when it has none. The innermost declaration of a
   * name is the one held. A name here hides the enclosing scope's binding and
   * any import or top-level symbol of the same name.
   */
  readonly nestedParams: ReadonlyMap<string, string | null>;
  /**
   * Parameters of the nested functions around the call that are the callback
   * of a call in another file (R-25): name to where the function was passed.
   * A name here is also in `nestedParams`, with null for its type.
   */
  readonly callbackParameters: ReadonlyMap<string, CallbackParameter>;
}

const NESTED_FUNCTION_TYPES = new Set([
  'arrow_function', 'function_declaration', 'function_expression', 'generator_function',
  'generator_function_declaration', 'method_definition',
]);
const NESTED_CLASS_TYPES = new Set(['class_declaration', 'abstract_class_declaration', 'class']);

/**
 * Every call and `new` expression in a declaration: its body, and its
 * parameters' default values.
 *
 * A call belongs to the nearest enclosing declaration that has a symbol.
 * Functions nested in a body (declarations, expressions, arrows, object-literal
 * methods) have none, so this descends into them and the calls there are the
 * enclosing declaration's (D098), and so are those of a class declared in the
 * body (L3), in which `this` and `super` are the class's own. It records what
 * each one changes on the way down, see {@link CallSite}. It does not descend
 * into a parameter's decorators, which `emitDecoratorEdges` reads as a scope
 * of their own.
 *
 * `callbackParameters` gives the parameters a function nested in the body
 * takes from the declaration the call around it reaches (R-25), by the node of
 * that function; `callbackParametersIn` is what finds them.
 */
function collectCallSites(
  bodyNode: SyntaxNode,
  paramsNode: SyntaxNode | null = null,
  callbackParameters: ReadonlyMap<number, readonly (string | null)[]> = new Map(),
  deferredCallbacks: ReadonlyMap<number, Omit<CallbackParameter, 'index'>> = new Map(),
  outerParams: ReadonlyMap<string, string | null> = new Map(),
): CallSite[] {
  const sites: CallSite[] = [];
  const consider = (
    node: SyntaxNode,
    ownThis: boolean,
    nestedParams: ReadonlyMap<string, string | null>,
    nestedCallbacks: ReadonlyMap<string, CallbackParameter>,
  ): void => {
    const t = nodeType(node);
    if (t === 'decorator') return;

    let innerOwnThis = ownThis;
    let innerParams = nestedParams;
    let innerCallbacks = nestedCallbacks;
    // A class in a body has no symbol, so its calls are the enclosing declaration's, which is
    // the caller the compiler gives them. `this` in it, in a field initializer as in a method,
    // is the class's and not the enclosing one's (L3).
    if (NESTED_CLASS_TYPES.has(t)) {
      innerOwnThis = true;
    } else if (NESTED_FUNCTION_TYPES.has(t)) {
      innerOwnThis = ownThis || t !== 'arrow_function';
      const declared = new Map([...nestedParams, ...declaredParams(node)]);
      // A parameter the function does not annotate is what the declaration of
      // the function it is passed to writes for it (R-25): the two parameter
      // lists are matched by position. A parameter that declares a type of its
      // own keeps it, and a name this function does not declare is not bound.
      const supplied = callbackParameters.get(node.id);
      if (supplied !== undefined) {
        for (const [name, type] of bindCallbackParameters(node, supplied, declared)) declared.set(name, type);
      }
      innerParams = declared;
      // A parameter the declaration of another file writes is not known here:
      // the call on it is written as one that file's row places (R-25).
      const deferred = deferredCallbacks.get(node.id);
      if (deferred !== undefined) {
        const found = new Map(nestedCallbacks);
        for (const [name, index] of parameterPositions(node)) {
          if (declared.get(name) === null) found.set(name, { ...deferred, index });
        }
        innerCallbacks = found;
      }
    } else if (t === 'call_expression' || t === 'new_expression') {
      sites.push({ call: node, ownThis, nestedParams, callbackParameters: nestedCallbacks });
    }
    for (const child of nodeNamedChildren(node)) consider(child, innerOwnThis, innerParams, innerCallbacks);
  };

  const outermost: ReadonlyMap<string, string | null> = new Map(outerParams);
  const noCallbacks: ReadonlyMap<string, CallbackParameter> = new Map();
  if (paramsNode !== null) consider(paramsNode, false, outermost, noCallbacks);
  // The body is the scope itself, not something nested in it. An arrow whose
  // body is a single call hands that call in, and a field initializer can be
  // a function with parameters of its own; both are considered whole. Anything
  // else is entered without the check on its own type, so that a class which
  // is the whole body of an arrow is read.
  const bodyType = nodeType(bodyNode);
  if (bodyType === 'call_expression' || bodyType === 'new_expression' || NESTED_FUNCTION_TYPES.has(bodyType)) {
    consider(bodyNode, false, outermost, noCallbacks);
  } else {
    for (const child of nodeNamedChildren(bodyNode)) consider(child, false, outermost, noCallbacks);
  }
  return sites;
}

/**
 * The call nodes {@link collectCallSites} finds, in the same order.
 *
 * Exported (D7, Stage 4) so `call-oracle.test.ts` can independently enumerate
 * the call sites `emitCallEdges` visits, as the ground truth for the
 * `onCallSite` accounting invariant — not part of the extractor's public
 * tool-facing surface.
 */
export function collectCalls(bodyNode: SyntaxNode, paramsNode: SyntaxNode | null = null): SyntaxNode[] {
  return collectCallSites(bodyNode, paramsNode).map((site) => site.call);
}

/**
 * What a function-like node writes for each of its parameters, in the order a
 * call gives them: the name it binds, the one class its annotation names, and
 * the parameter types of a function type (R-25). Stored on the declaration's
 * row, so a call in another file can read it.
 */
function paramsOfDeclaration(node: SyntaxNode): readonly ParamSignature[] {
  const list = node.childForFieldName('parameters') ?? findChildByType(node, 'formal_parameters');
  if (list === null) return [];
  const params: ParamSignature[] = [];
  for (const param of nodeNamedChildren(list)) {
    // A `this` parameter takes no argument, and anything else in the list is
    // not a parameter (a comment).
    if (isThisParameter(param)) continue;
    if (!PARAMETER_TYPES.has(nodeType(param))) continue;
    const pattern = param.childForFieldName('pattern') ?? findChildByType(param, 'identifier');
    const callback = callbackParameterTypes(param);
    const annotation = findChildByType(param, 'type_annotation');
    const written = annotation === null ? undefined : typesIn(annotation)[0];
    const properties = written === undefined ? [] : objectPropertyList(written, () => null);
    params.push({
      name: pattern !== null && nodeType(pattern) === 'identifier' ? pattern.text : null,
      type: annotationTypeName(param),
      ...(callback === null ? {} : { callback }),
      ...(properties.length === 0 ? {} : { properties }),
    });
  }
  return params;
}

/** The parameters a function-like node declares: name to annotated type, or null. */
function declaredParams(fn: SyntaxNode): Map<string, string | null> {
  const declared = new Map<string, string | null>();
  // `x => ...` has one bare identifier in place of a parameter list.
  const single = fn.childForFieldName('parameter');
  if (single !== null) declared.set(single.text, null);

  const list = fn.childForFieldName('parameters');
  if (list === null) return declared;
  for (const [name, type] of paramsIn(list)) declared.set(name, type);
  return declared;
}

/**
 * The names of the parameters a function-like node declares. `declaredParams`
 * reads their types too, and reading a type asks this of the functions around it.
 */
function declaredParamNames(fn: SyntaxNode): Set<string> {
  const single = fn.childForFieldName('parameter');
  const names = new Set<string>(single === null ? [] : [single.text]);
  const list = fn.childForFieldName('parameters');
  for (const param of list === null ? [] : nodeNamedChildren(list)) {
    const pattern = param.childForFieldName('pattern') ?? findChildByType(param, 'identifier');
    for (const name of pattern === null ? [] : namesBoundBy(pattern)) names.add(name);
  }
  return names;
}

/**
 * The parameters a declaration writes, in the order a call gives arguments to
 * them, or null when two declarations of one name write different ones.
 */
type WrittenParameters = readonly SyntaxNode[] | null;

/** What a file's own declarations write for their parameters, and the names it imports. */
interface FileDeclarations {
  /** By the name a call reaches the declaration by: `withTool`, `Runner.runAll`, `Runnable.each`. */
  readonly parameters: ReadonlyMap<string, WrittenParameters>;
  /**
   * The type an `Event<X>`-typed member hands the listener it is called with,
   * by the name a call reaches the member by: `Emitter.onEvent` → `[Tool]`
   * (R-22). Another file's member has no entry: the type argument is stored
   * nowhere yet.
   */
  readonly events: ReadonlyMap<string, readonly (string | null)[]>;
  /**
   * The function-valued properties of each type this file declares, by the
   * type's name and then the property's (O): `Options.onReady → [Tool]`.
   * Another file's type has no entry.
   */
  readonly properties: ReadonlyMap<string, ObjectProperties>;
  readonly imported: ReadonlySet<string>;
}

const fileDeclarations = new WeakMap<Tree, FileDeclarations>();

/**
 * What the file `at` is written in declares, by the name a call reaches each
 * declaration. Read once per parse: every call site that passes a function asks
 * for it.
 */
function declarationsOfFile(at: SyntaxNode): FileDeclarations {
  const known = fileDeclarations.get(at.tree);
  if (known !== undefined) return known;
  const topLevel = nodeChildren(at.tree.rootNode);
  const parameters = new Map<string, WrittenParameters>();
  const events = new Map<string, readonly (string | null)[]>();
  const shapes = new Map<string, SyntaxNode>();
  for (const node of topLevel) {
    const declaration = topLevelDeclaration(node);
    if (declaration === null) continue;
    recordWrittenParameters(declaration, parameters);
    recordEventTypes(declaration, events);
    const name = declaration.childForFieldName('name')?.text;
    const shape = objectShapeOfDeclaration(declaration);
    if (name !== undefined && shape !== null) shapes.set(name, shape);
  }
  const properties = new Map<string, ObjectProperties>();
  const resolve = (name: string, seen: ReadonlySet<string>): ObjectProperties | null => {
    const shape = shapes.get(name);
    if (shape === undefined || seen.has(name)) return null;
    return objectPropertiesOf(shape, (inner) => resolve(inner, new Set([...seen, name])));
  };
  for (const [name, shape] of shapes) properties.set(name, objectPropertiesOf(shape, (inner) => resolve(inner, new Set([name]))));
  const read: FileDeclarations = {
    parameters,
    events,
    properties,
    imported: new Set([...namedImportBindings(topLevel).keys(), ...namespaceImportModules(topLevel).keys()]),
  };
  fileDeclarations.set(at.tree, read);
  return read;
}

/**
 * The `Event<X>` members a class or interface body declares, by member name,
 * with the one type each hands its listener (R-22). Read from the member's own
 * annotation: a field, an interface property signature, or — for a class — a
 * constructor parameter property.
 */
function eventSignaturesOf(body: SyntaxNode, isInterface: boolean): readonly EventSignature[] {
  const found: EventSignature[] = [];
  for (const member of nodeNamedChildren(body)) {
    const t = nodeType(member);
    if (t !== 'public_field_definition' && t !== 'property_signature') continue;
    const name = member.childForFieldName('name')?.text;
    const listener = eventListenerType(findChildByType(member, 'type_annotation'));
    if (name !== undefined && listener !== null) found.push({ member: name, type: listener });
  }
  if (isInterface) return found;
  // A constructor parameter property is a member too.
  for (const member of nodeNamedChildren(body)) {
    if (nodeType(member) !== 'method_definition' || member.childForFieldName('name')?.text !== 'constructor') continue;
    const params = member.childForFieldName('parameters');
    for (const param of params === null ? [] : nodeNamedChildren(params)) {
      if (!nodeChildren(param).some((child) => PARAMETER_PROPERTY_MARKS.has(nodeType(child)))) continue;
      const name = findChildByType(param, 'identifier')?.text;
      const listener = eventListenerType(findChildByType(param, 'type_annotation'));
      if (name !== undefined && listener !== null) found.push({ member: name, type: listener });
    }
  }
  return found;
}

/**
 * The type each `Event<X>`-typed member declares for its listener, recorded
 * under the name a call reaches the member by (R-22). Only `Event` is read:
 * its call signature hands the listener one `X`, and another generic name makes
 * no claim this resolver can check.
 */
function recordEventTypes(declaration: SyntaxNode, into: Map<string, readonly (string | null)[]>): void {
  const t = nodeType(declaration);
  if (t !== 'class_declaration' && t !== 'abstract_class_declaration' && t !== 'interface_declaration') return;
  const name = declaration.childForFieldName('name')?.text;
  const body = declaration.childForFieldName('body') ?? findChildByType(declaration, t === 'interface_declaration' ? 'interface_body' : 'class_body');
  if (name === undefined || body === null) return;
  for (const event of eventSignaturesOf(body, t === 'interface_declaration')) into.set(`${name}.${event.member}`, [event.type]);
}

/**
 * The one class an `Event<X>` annotation names for the listener, or null.
 * `Event<Tool | Other>` names two, `Event<Tool[]>` none, and a type parameter
 * says nothing the resolver can place.
 */
function eventListenerType(annotation: SyntaxNode | null): string | null {
  if (annotation === null || nodeType(annotation) !== 'type_annotation') return null;
  const written = typesIn(annotation)[0];
  if (written === undefined || nodeType(written) !== 'generic_type') return null;
  if (written.childForFieldName('name')?.text !== 'Event') return null;
  const args = written.childForFieldName('type_arguments');
  const only = args === null ? [] : typesIn(args);
  if (only.length !== 1) return null;
  const listener = instanceNameOf(only[0], false);
  return listener === null || listener.includes(UNION_SEPARATOR) ? null : listener;
}

/** The parameters `declaration` writes, recorded under the name a call reaches it by. */
function recordWrittenParameters(declaration: SyntaxNode, into: Map<string, WrittenParameters>): void {
  const t = nodeType(declaration);
  if (t === 'function_declaration' || t === 'generator_function_declaration' || t === 'function_signature') {
    recordParameters(declaration.childForFieldName('name')?.text ?? null, declaration.childForFieldName('parameters'), into);
    return;
  }
  if (t === 'lexical_declaration' || t === 'variable_declaration') {
    const declarator = findChildByType(declaration, 'variable_declarator');
    const value = declarator?.childForFieldName('value') ?? null;
    // An annotation on the constant is what a call of it sees, and says the
    // parameters itself; only a function written as the value is read here.
    if (declarator === null || value === null || !isFunctionValue(value) || findChildByType(declarator, 'type_annotation') !== null) return;
    recordParameters(declarator.childForFieldName('name')?.text ?? null, value.childForFieldName('parameters'), into);
    return;
  }
  if (t === 'class_declaration' || t === 'abstract_class_declaration') {
    const name = declaration.childForFieldName('name')?.text;
    const body = declaration.childForFieldName('body') ?? findChildByType(declaration, 'class_body');
    if (name === undefined || body === null) return;
    for (const member of nodeNamedChildren(body)) {
      const mt = nodeType(member);
      const isMethod = mt === 'method_definition' || METHOD_SIGNATURE_TYPES.has(mt);
      if (!isMethod || nodeChildren(member).some((child) => nodeType(child) === 'get' || nodeType(child) === 'set')) continue;
      recordParameters(`${name}.${member.childForFieldName('name')?.text ?? ''}`, member.childForFieldName('parameters'), into);
    }
    return;
  }
  if (t === 'interface_declaration') {
    const name = declaration.childForFieldName('name')?.text;
    if (name === undefined) return;
    for (const member of interfaceMethodsOf(declaration)) {
      recordParameters(`${name}.${member.childForFieldName('name')?.text ?? ''}`, member.childForFieldName('parameters'), into);
    }
  }
}

function recordParameters(name: string | null, list: SyntaxNode | null, into: Map<string, WrittenParameters>): void {
  if (name === null || list === null) return;
  // An overload set or two merged declarations of one name may write different
  // parameters: neither is read, rather than one that may not be the one called.
  if (into.has(name)) {
    into.set(name, null);
    return;
  }
  into.set(name, writtenParameters(list));
}

/** The parameters of a parameter list, in the order arguments are given to them. */
function writtenParameters(list: SyntaxNode): readonly SyntaxNode[] {
  const parameters: SyntaxNode[] = [];
  for (const param of nodeNamedChildren(list)) {
    // A `this` parameter takes no argument, and anything else in the list is
    // not a parameter (a comment).
    if (isThisParameter(param)) continue;
    if (!PARAMETER_TYPES.has(nodeType(param))) continue;
    parameters.push(param);
  }
  return parameters;
}

/**
 * The parameters a callback written at `param` has, by position: `param` is
 * annotated with a function type, and each parameter of that type names one
 * class, or null. A parameter the type gives no class — a union, an array, a
 * type parameter with no constraint — is null, and so is one destructured.
 */
function callbackParameterTypes(param: SyntaxNode): readonly (string | null)[] | null {
  const annotation = findChildByType(param, 'type_annotation');
  const written = annotation === null ? undefined : typesIn(annotation)[0];
  if (written === undefined || nodeType(written) !== 'function_type') return null;
  const list = written.childForFieldName('parameters');
  if (list === null) return null;
  const types: (string | null)[] = [];
  for (const each of nodeNamedChildren(list)) {
    if (!PARAMETER_TYPES.has(nodeType(each))) continue;
    const pattern = each.childForFieldName('pattern') ?? findChildByType(each, 'identifier');
    types.push(pattern !== null && nodeType(pattern) === 'identifier' ? annotationTypeName(each) : null);
  }
  return types;
}

/**
 * The parameters of `fn` that the call it is passed to gives a type, as name
 * to type: the function's own parameter list and the function type the
 * declaration writes, matched by position. A parameter that writes a type of
 * its own keeps it, and one destructured binds no name.
 */
function bindCallbackParameters(
  fn: SyntaxNode,
  supplied: readonly (string | null)[],
  declared: ReadonlyMap<string, string | null>,
): [string, string][] {
  const bound: [string, string][] = [];
  for (const [name, position] of parameterPositions(fn)) {
    const type = supplied[position] ?? null;
    // Only a name this function declares, and only one it does not annotate.
    if (type !== null && declared.get(name) === null) bound.push([name, type]);
  }
  return bound;
}

/**
 * The parameters a function-like node declares, by name, with the position an
 * argument is given at: a `this` parameter takes no argument and is not among
 * them, and a destructured one binds no one name.
 */
function parameterPositions(fn: SyntaxNode): [string, number][] {
  const positions: [string, number][] = [];
  // `x => …` writes its one parameter in place of a list.
  const single = fn.childForFieldName('parameter');
  if (single !== null) {
    if (nodeType(single) === 'identifier') positions.push([single.text, 0]);
    return positions;
  }
  const list = fn.childForFieldName('parameters');
  let position = 0;
  for (const param of list === null ? [] : nodeNamedChildren(list)) {
    if (isThisParameter(param)) continue;
    const at = position++;
    if (!PARAMETER_TYPES.has(nodeType(param))) continue;
    const pattern = param.childForFieldName('pattern') ?? findChildByType(param, 'identifier');
    if (pattern !== null && nodeType(pattern) === 'identifier') positions.push([pattern.text, at]);
  }
  return positions;
}

/**
 * The parameters each function passed as an argument is given by the
 * declaration the call reaches, by the node of that function (R-25).
 *
 * Only a declaration of this file is read. Another file's parameter list is
 * not in the tree this pass has, and a call whose declaration is not here binds
 * nothing: no edge rather than one guessed from a name. A call written with a
 * type argument, through a chain, or with a spread is not read either — its
 * positions are not the ones written.
 */
function callbackParametersIn(
  env: LocalTypeEnvironment,
  sites: readonly CallSite[],
  names: ScopeNames,
): CallbackBindings {
  const bound = new Map<number, readonly (string | null)[]>();
  const deferred = new Map<number, { readonly node: SyntaxNode; readonly passed: Omit<CallbackParameter, 'index'> }>();
  for (const site of sites) {
    const { call } = site;
    if (nodeType(call) !== 'call_expression') continue;
    const list = call.childForFieldName('arguments');
    if (list === null || nodeType(list) !== 'arguments' || call.childForFieldName('type_arguments') !== null) continue;
    const written = typesIn(list);
    // A function given as an argument, or written as a property of one, may
    // take its parameters from the declaration the call reaches (R-25, O).
    if (!written.some((each) => isFunctionValue(each) || nodeType(each) === 'object') || written.some((each) => nodeType(each) === 'spread_element')) continue;
    const parsed = parseCallee(call);
    if (parsed === null || parsed.through !== undefined) continue;
    // An array method's declaration is the library's, so it is never one this
    // build stores, and `xs: Array<T>` binds the receiver to the head name
    // `Array` first. The element type the annotation writes is what the first
    // parameter of the function passed takes (R-26).
    const elementTypes = elementCallbackTypes(env, site, parsed, names);
    const elementArgument = written[0];
    if (elementTypes !== null && elementArgument !== undefined && isFunctionValue(elementArgument)) {
      bound.set(elementArgument.id, elementTypes);
      continue;
    }
    // The same for a `.then` callback, which is given what a `Promise<X>`
    // receiver holds (P).
    const thenTypes = promiseCallbackTypes(env, site, parsed, names);
    const thenArgument = written[0];
    if (thenTypes !== null && thenArgument !== undefined && isFunctionValue(thenArgument)) {
      bound.set(thenArgument.id, thenTypes);
      continue;
    }
    const resolved = resolveCallSite(env, site, parsed, names);
    if (resolved === null || resolved.through !== undefined) continue;
    const file = declarationsOfFile(call);
    // A name the file imports, and one a namespace import reaches, is the
    // module's declaration, and is not read here.
    const root = resolved.callee.split('.')[0] ?? resolved.callee;
    const parameters = resolved.importModule !== undefined || file.imported.has(root) ? undefined : file.parameters.get(resolved.callee);
    // Two declarations of the name in this file write parameters neither of which
    // may be the one called: no binding at all, not a deferred one.
    if (parameters === null) continue;
    // A member this file declares `Event<X>` hands the listener passed at the
    // first position one `X` (R-22). A member of another file keeps no type
    // argument, so only a member declared here is read.
    const listener = parameters === undefined && resolved.importModule === undefined ? file.events.get(resolved.callee) : undefined;
    // A function written as a property of an argument object literal takes what
    // the declaration writes for that property: the type literal is the only
    // place its name and parameter types are written (O). A member of another
    // file keeps no property types, so only this file's declaration is read.
    if (parameters !== undefined) {
      for (const [position, argument] of written.entries()) {
        if (nodeType(argument) !== 'object') continue;
        const parameter = parameters[position];
        if (parameter === undefined) continue;
        for (const [node, types] of literalCallbackTypes(parameter, argument, file)) bound.set(node, types);
      }
    } else {
      // The declaration is another file's. Each function written as a property
      // of an object argument is deferred by the property's name (O): the
      // declaration's `properties` and the named type's row place it.
      for (const [position, argument] of written.entries()) {
        if (nodeType(argument) !== 'object') continue;
        for (const property of nodeNamedChildren(argument)) {
          if (nodeType(property) !== 'pair') continue;
          const key = property.childForFieldName('key')?.text;
          const value = property.childForFieldName('value');
          if (key === undefined || value === null || !isFunctionValue(value)) continue;
          deferred.set(value.id, {
            node: value,
            passed: { callee: resolved.callee, resolution: resolved.resolution, position, property: key, ...(resolved.importModule === undefined ? {} : { importModule: resolved.importModule }) },
          });
        }
      }
    }
    for (const [position, argument] of written.entries()) {
      if (!isFunctionValue(argument)) continue;
      if (parameters === undefined) {
        if (listener !== undefined && position === 0) {
          bound.set(argument.id, listener);
          continue;
        }
        // The declaration is another file's: the call is written for that file's
        // row to place, and stores no edge when it names no class (R-25).
        deferred.set(argument.id, {
          node: argument,
          passed: { callee: resolved.callee, resolution: resolved.resolution, position, ...(resolved.importModule === undefined ? {} : { importModule: resolved.importModule }) },
        });
        continue;
      }
      const parameter = parameters[position];
      const types = parameter === undefined ? null : callbackParameterTypes(parameter);
      if (types !== null && types.some((type) => type !== null)) bound.set(argument.id, types);
    }
  }
  return { bound, deferred };
}

/**
 * The array methods whose first callback parameter is one element of the
 * receiver, as `Array.prototype` declares them: `xs.forEach((x) => …)` gives
 * `x` the element type. `reduce` is deliberately absent — its first parameter
 * is the accumulator, and a call may pass an initial value of another type.
 * `Map.forEach` is absent too: its first parameter is the map's value, which
 * is the type argument E carries and this reads nowhere (R-22).
 */
const ELEMENT_CALLBACK_METHODS = new Set(['every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'forEach', 'map', 'some', 'sort', 'toSorted']);

/**
 * The parameter types an array method's callback takes from the receiver, or
 * null when the call is not one: `tools.forEach((t) => …)` makes its first
 * parameter one element of `tools` (R-26). Only a receiver whose element type
 * is written on it — a parameter, a field or a constructor parameter property
 * of an array type (R-27) — and only where no local or nested parameter of the
 * name shadows it.
 */
function elementCallbackTypes(
  env: LocalTypeEnvironment,
  site: CallSite,
  parsed: ParsedCallee,
  names: ScopeNames,
): readonly (string | null)[] | null {
  const { receiver, method } = parsed;
  if (receiver === null || parsed.element === true || parsed.constructed !== undefined || parsed.through !== undefined) return null;
  if (!ELEMENT_CALLBACK_METHODS.has(method)) return null;
  const root = receiver.split('.')[0] ?? receiver;
  if (site.ownThis && root === 'this') return null;
  if (visibleDeclaration(names.declarations, root, site.call) !== null || site.nestedParams.has(root)) return null;
  const element = env.elementOf(receiver);
  return element === null ? null : [element.type];
}

/** The function-valued properties of a written object type, by name (O). */
type ObjectProperties = ReadonlyMap<string, readonly (string | null)[]>;

/**
 * The function-valued properties an object type writes, by name (O). An
 * intersection merges its parts, and a name two parts write differently is
 * dropped; a union keeps only a name every member writes the same; a name the
 * file declares is followed. Only a property written as a function type is
 * read — a method signature is not, as `callbackParameterTypes` reads an
 * annotation.
 */
function objectPropertiesOf(shape: SyntaxNode, resolve: (name: string) => ObjectProperties | null): ObjectProperties {
  const t = nodeType(shape);
  if (t === 'object_type' || t === 'interface_body') {
    const found = new Map<string, readonly (string | null)[]>();
    for (const member of nodeNamedChildren(shape)) {
      const mt = nodeType(member);
      if (mt !== 'property_signature' && mt !== 'public_field_definition') continue;
      const name = member.childForFieldName('name')?.text;
      const types = callbackParameterTypes(member);
      if (name !== undefined && types !== null) found.set(name, types);
    }
    return found;
  }
  if (t === 'parenthesized_type') {
    const inner = typesIn(shape)[0];
    return inner === undefined ? new Map() : objectPropertiesOf(inner, resolve);
  }
  if (t === 'union_type' || t === 'intersection_type') {
    const maps = membersOf(shape).map((part) => objectPropertiesOf(part, resolve));
    const [first, ...rest] = maps;
    if (first === undefined) return new Map();
    if (t === 'union_type') {
      const common = new Map<string, readonly (string | null)[]>();
      for (const [name, types] of first) if (rest.every((map) => sameParameterTypes(map.get(name), types))) common.set(name, types);
      return common;
    }
    const merged = new Map<string, readonly (string | null)[]>();
    const conflicting = new Set<string>();
    for (const map of maps) {
      for (const [name, types] of map) {
        const known = merged.get(name);
        if (known === undefined) merged.set(name, types);
        else if (!sameParameterTypes(known, types)) conflicting.add(name);
      }
    }
    for (const name of conflicting) merged.delete(name);
    return merged;
  }
  if (t === 'type_identifier') {
    const name = shape.text;
    return resolve(name) ?? new Map();
  }
  return new Map();
}

function sameParameterTypes(a: readonly (string | null)[] | undefined, b: readonly (string | null)[]): boolean {
  return a !== undefined && a.length === b.length && a.every((type, i) => type === b[i]);
}

/** The same properties as a list, for a symbol row (O). */
function objectPropertyList(shape: SyntaxNode, resolve: (name: string) => ObjectProperties | null): readonly ObjectProperty[] {
  return [...objectPropertiesOf(shape, resolve)].map(([name, callback]) => ({ name, callback }));
}

/** The written shape a declaration's name stands for: an interface's body, or an alias's value (O). */
function objectShapeOfDeclaration(declaration: SyntaxNode): SyntaxNode | null {
  const t = nodeType(declaration);
  if (t === 'interface_declaration') return declaration.childForFieldName('body') ?? findChildByType(declaration, 'interface_body');
  if (t === 'type_alias_declaration') return declaration.childForFieldName('value');
  return null;
}

/**
 * The functions written as properties of the object literal `argument`, each
 * with the parameter types the declaration writes for that property (O).
 *
 * An object type, an intersection's literal parts, a union every member agrees
 * on, and a named type this file declares are read. A named type another file
 * declares is not: its property types are stored on its own row, which the
 * cross-file placement reads (D320).
 */
function literalCallbackTypes(parameter: SyntaxNode, argument: SyntaxNode, file: FileDeclarations): [number, readonly (string | null)[]][] {
  const annotation = findChildByType(parameter, 'type_annotation');
  const written = annotation === null ? undefined : typesIn(annotation)[0];
  if (written === undefined) return [];
  const declared = objectPropertiesOf(written, (name) => file.properties.get(name) ?? null);
  if (declared.size === 0) return [];
  const bound: [number, readonly (string | null)[]][] = [];
  for (const property of nodeNamedChildren(argument)) {
    if (nodeType(property) !== 'pair') continue;
    const key = property.childForFieldName('key')?.text;
    const value = property.childForFieldName('value');
    const types = key === undefined ? undefined : declared.get(key);
    if (types !== undefined && value !== null && isFunctionValue(value)) bound.push([value.id, types]);
  }
  return bound;
}

/**
 * The parameter types a `.then` callback takes from its receiver, or null:
 * `p.then((t) => …)` makes its first parameter the value a `Promise<X>`
 * annotation holds (P). `catch`'s callback is given the rejection reason and
 * `finally`'s nothing, so neither is read here, and a receiver with no written
 * `Promise<X>` — a call result, a local — says nothing.
 */
function promiseCallbackTypes(
  env: LocalTypeEnvironment,
  site: CallSite,
  parsed: ParsedCallee,
  names: ScopeNames,
): readonly (string | null)[] | null {
  const { receiver, method } = parsed;
  if (receiver === null || method !== 'then' || parsed.element === true || parsed.constructed !== undefined || parsed.through !== undefined) return null;
  const root = receiver.split('.')[0] ?? receiver;
  if (site.ownThis && root === 'this') return null;
  if (visibleDeclaration(names.declarations, root, site.call) !== null || site.nestedParams.has(root)) return null;
  const value = env.promiseValueOf(receiver);
  return value === null ? null : [value.type];
}

/**
 * The parameters of the nested functions `node` is written inside, outermost
 * first, up to the scope's own body or parameter list. The scope's parameters
 * the walk already reads through {@link ScopeNames}.
 *
 * A callback deferred to another file is walked again from the callback alone,
 * so the parameters of the functions around it are not in the walk any more.
 * They are still in scope for every call inside it — `progress` in
 * `const report = (progress: Progress) => subscribe((s) => progress.report(s))`
 * — and dropping them lost calls that agreed before the cross-file halves.
 * The scope's own parameters are deliberately left out: they are read as the
 * file's declarations are, which is what resolves a destructured parameter's
 * members (`{ launch }: Options`) where seeding it as a bare null name would
 * hide them.
 */
function enclosingParams(node: SyntaxNode, bodyNode: SyntaxNode, paramsNode: SyntaxNode | null): Map<string, string | null> {
  const scopes: SyntaxNode[] = [];
  for (let n = node.parent; n !== null; n = n.parent) {
    if (n === paramsNode) break;
    if (NESTED_FUNCTION_TYPES.has(nodeType(n))) scopes.push(n);
    // A field initializer can itself be a function, with parameters of its own.
    if (n === bodyNode) break;
  }
  const declared = new Map<string, string | null>();
  for (const scope of scopes.reverse()) for (const [name, type] of declaredParams(scope)) declared.set(name, type);
  return declared;
}

/**
 * `sites` with the calls a callback parameter changed read again: those inside
 * a function the call passes, which the first walk read without what the
 * declaration says for them.
 *
 * A same-file binding walks the whole scope again, because the binding is in
 * the scope's own map. A binding from another file touches only the function
 * that was passed, and only that function's body is walked: a whole-scope walk
 * would resolve every call in the scope twice, and a scope that registers one
 * callback can hold hundreds of calls that say nothing about it.
 */
function sitesWithCallbacks(
  sites: readonly CallSite[],
  bodyNode: SyntaxNode,
  paramsNode: SyntaxNode | null,
  bindings: CallbackBindings,
): readonly CallSite[] {
  if (bindings.bound.size > 0) return collectCallSites(bodyNode, paramsNode, bindings.bound, deferredInfo(bindings.deferred));
  if (bindings.deferred.size === 0) return sites;
  const passed = [...bindings.deferred.values()];
  // A callback inside another was read by the walk of the one around it.
  const outermost = passed.filter(({ node }) => !passed.some(({ node: other }) => other.id !== node.id && other.startIndex <= node.startIndex && node.endIndex <= other.endIndex));
  const inside = (site: CallSite, node: SyntaxNode): boolean => node.startIndex <= site.call.startIndex && site.call.endIndex <= node.endIndex;
  const read: CallSite[] = sites.filter((site) => !outermost.some(({ node }) => inside(site, node)));
  for (const { node } of outermost) read.push(...collectCallSites(node, null, new Map(), deferredInfo(bindings.deferred), enclosingParams(node, bodyNode, paramsNode)));
  return read.sort((a, b) => a.call.startIndex - b.call.startIndex);
}

/** The deferred bindings by the node of the function each names. */
function deferredInfo(deferred: CallbackBindings['deferred']): ReadonlyMap<number, Omit<CallbackParameter, 'index'>> {
  return new Map([...deferred].map(([id, { passed }]) => [id, passed]));
}

/** What a call's function-valued arguments take from the declaration they are passed to. */
interface CallbackBindings {
  /** The parameters each function is given, for a declaration in the same file. */
  readonly bound: ReadonlyMap<number, readonly (string | null)[]>;
  /** Where each function is passed, for a declaration in another file, by the node of that function. */
  readonly deferred: ReadonlyMap<number, { readonly node: SyntaxNode; readonly passed: Omit<CallbackParameter, 'index'> }>;
}

/** The parameters in a parameter list: name to annotated type, or null. */
function paramsIn(list: SyntaxNode): Map<string, string | null> {
  const declared = new Map<string, string | null>();
  for (const param of nodeNamedChildren(list)) {
    const pattern = param.childForFieldName('pattern') ?? findChildByType(param, 'identifier');
    if (pattern === null) continue;
    if (nodeType(pattern) === 'identifier') {
      declared.set(pattern.text, annotationTypeName(param));
      continue;
    }
    // Destructured: none of the names has a type this resolver can read.
    for (const name of namesBoundBy(pattern)) declared.set(name, null);
  }
  return declared;
}

const DEFAULTED_PATTERN_TYPES = new Set(['assignment_pattern', 'object_assignment_pattern']);

/**
 * Every name a binding pattern binds (`x`, `{ a, b: c }`, `[d, ...e]`). A
 * default value (`{ a = make() }`) and a computed key (`{ [key]: a }`) are
 * expressions, and no name in them is bound.
 */
function namesBoundBy(pattern: SyntaxNode): string[] {
  const bound: string[] = [];
  const visit = (node: SyntaxNode): void => {
    const nt = nodeType(node);
    if (nt === 'identifier' || nt === 'shorthand_property_identifier_pattern') bound.push(node.text);
    if (nt === 'computed_property_name') return;
    if (DEFAULTED_PATTERN_TYPES.has(nt)) {
      const left = node.childForFieldName('left');
      if (left !== null) visit(left);
      return;
    }
    for (const child of nodeNamedChildren(node)) visit(child);
  };
  visit(pattern);
  return bound;
}

const NAMED_LOCAL_DECLARATION_TYPES = new Set([
  'function_declaration', 'generator_function_declaration', 'class_declaration', 'abstract_class_declaration',
  'enum_declaration',
]);
const FUNCTION_EXPRESSION_TYPES = new Set(['function_expression', 'generator_function']);
/** Where a call goes: the name, how it was read, and the module when a dynamic import names it. */
interface ResolvedCall {
  readonly callee: string;
  readonly resolution: CallerResolution;
  readonly importModule?: string;
  /** The members read between the receiver `callee` begins with and its method. */
  readonly through?: readonly ChainStep[];
  /** The receiver is a parameter of a function passed as an argument, type unknown here (R-25). */
  readonly callback?: CallbackParameter;
}

/** The rules whose receiver is a value or a class with members a chain can go on from. */
const CHAIN_ROOT_RESOLUTIONS: ReadonlySet<CallerResolution> = new Set<CallerResolution>([
  'this_method',
  'field_type',
  'parameter_type',
  'new_expression',
  'static_method',
  'return_type',
  'cast_type',
]);

/**
 * Resolve one call site. A name is read by the nearest declaration around the
 * call: one in a block or a nested function, then the scope's own parameters,
 * then the file's imports and declarations (D104, D116, D117).
 */
function resolveCallSite(
  env: LocalTypeEnvironment,
  site: CallSite,
  parsed: ParsedCallee,
  names: ScopeNames,
  isConstruction = false,
  depth = 0,
): ResolvedCall | null {
  const { through } = parsed;
  // `ns.member…m()`: a chain whose head is a namespace import starts at a name
  // the module exports — a class for a static method, a constant for a value —
  // and the call is on it (R-24). A first step that is called or awaited is the
  // module's function, and a chain from what it returns is not read.
  if (through !== undefined && through.length > 0 && parsed.receiver !== null && parsed.returned !== true && parsed.constructed === undefined && parsed.element !== true) {
    const module = namespaceReceiver(env, site, parsed.receiver, names);
    const [first] = through;
    if (module !== undefined && first !== undefined && first.called !== true && first.awaited !== true) {
      const rest = through.slice(1).map((step) => withArgumentsRead(env, site, step, names, depth));
      return { callee: `${first.member}.${parsed.method}`, resolution: 'static_method', importModule: module, ...(rest.length === 0 ? {} : { through: rest }) };
    }
  }
  if (through !== undefined) {
    const literal = literalRootOf(site, parsed, through, names);
    if (literal !== null) return resolveThroughLiteral(env, site, parsed.method, literal, names, depth);
  }
  const direct = parsed.returned === true ? resolveReturned(env, site, parsed, names) : resolveReceiver(env, site, parsed, names, isConstruction, depth);
  if (through === undefined) {
    // `this.f.m()` where the class has no binding for `f` (it inherits the
    // field, or `this` is what a `this` parameter says): `f` read as a member
    // of what `this` is. An element of a field is not that member (R-27).
    const thisField = direct === null && parsed.receiver !== null && parsed.element !== true ? /^this\.([^.]+)$/.exec(parsed.receiver) : null;
    const field = thisField?.[1];
    if (field === undefined) return direct;
    // The class's own field, set from a call and saying no type, is what the call returns.
    // (Where the function around has a `this` of its own, a call on `this` is not placed at all.)
    const source = names.fieldSources?.get(field);
    const fromSource = source === undefined ? null : resolveFieldSource(env, site, source, parsed.method, names);
    return fromSource ?? resolveCallSite(env, site, { receiver: 'this', method: parsed.method, through: [{ member: field }] }, names);
  }
  // A chain goes on from one class placed by the file's own evidence: not
  // from a module (`ns.a.m()`), not from a union, and not from a parameter of
  // a function passed as an argument — what the first call returns is another
  // file's to say, and `em.createQueryBuilder().update(…)` is not a call of
  // `update` on `em`'s class (R-25).
  if (direct === null || !CHAIN_ROOT_RESOLUTIONS.has(direct.resolution) || direct.callee.includes(UNION_SEPARATOR) || direct.callback !== undefined) return null;
  // The receiver may be a constant that was itself set from a chain.
  return { ...direct, through: [...(direct.through ?? []), ...through.map((step) => withArgumentsRead(env, site, step, names, depth))] };
}

/**
 * `method` of what the function `parsed.receiver` returns: the name as a bare
 * call of it is read, so a function the file imports or declares and no
 * local, with the return as the first step of the chain.
 */
function resolveReturned(env: LocalTypeEnvironment, site: CallSite, parsed: ParsedCallee, names: ScopeNames): ResolvedCall | null {
  const called = parsed.receiver === null ? null : resolveName(env, parsed.receiver, site.call, names);
  if (called === null || site.nestedParams.has(called.callee)) return null;
  return { ...called, callee: `${called.callee}.${parsed.method}`, resolution: 'return_type' };
}

/** Whether a JSDoc `@type` is written just before `node`: on a declaration, or as a cast of an expression. */
function isTypedByAComment(node: SyntaxNode): boolean {
  const before = node.previousNamedSibling;
  return before !== null && nodeType(before) === 'comment' && before.text.includes('@type');
}

/** Whether what `call` is called on is written `(await x)`. */
function isOnAnAwaited(call: SyntaxNode): boolean {
  const object = call.childForFieldName('function')?.childForFieldName('object') ?? null;
  return object !== null && unwrapAwaitedReceiver(object) !== object;
}

/** How many constants set one from another are followed (`const a = x.f(); const b = a.g(); b.m()`). */
const MAX_LOCAL_SOURCES = 4;

/**
 * `method` called on a constant, read as called on the expression the
 * constant was set from (`const q = repo.find(); q.m()` as `repo.find().m()`)
 * and on the member the pattern took out of it. Null when the expression is
 * not one a call can be written on by the rules above, and when the name it
 * starts at is another declaration's at the call than at the constant.
 */
function resolveLocalSource(env: LocalTypeEnvironment, site: CallSite, source: LocalSource, method: string, names: ScopeNames, depth: number): ResolvedCall | null {
  if (depth >= MAX_LOCAL_SOURCES) return null;
  const value = unwrapValue(source.value);
  // `const x = e as C`: the declaration states the constant's type, so the
  // call is on a `C` however `e` was typed (R-21). `as any` and a cast to a
  // union, an anonymous type or a primitive state no class to read.
  const cast = castTypeName(value);
  if (cast !== null) {
    const through = source.path.map((member) => ({ member }));
    return { callee: `${cast}.${method}`, resolution: 'cast_type', ...(through.length === 0 ? {} : { through }) };
  }
  const t = nodeType(value);
  const parsed = t === 'identifier' || t === 'this' ? { receiver: value.text, method } : parseReceiver(value, method);
  if (parsed === null) return null;
  const root = parsed.receiver?.split('.')[0];
  if (root !== undefined && root !== 'this' && !isSameDeclaration(names, root, source.value, site.call)) return null;
  // A `this` in the initializer is the one written where the constant is
  // declared, not the one at the call: `const that = this` in a method and
  // `that.m()` in a function of its own `this` is the method's class (R-20).
  // A declaration inside such a function takes that function's `this`, which
  // says nothing, and still resolves to no edge.
  const at = root === 'this' ? { ...site, ownThis: source.ownThis } : site;
  // A for-of name is one element of what the loop runs over, when that is a
  // receiver whose element type is written (R-27).
  const isElement = source.element === true && parsed.returned !== true && parsed.constructed === undefined && parsed.through === undefined;
  const withElement = isElement ? { ...parsed, element: true as const } : parsed;
  const through = [...(parsed.through ?? []), ...source.path.map((member) => ({ member }))];
  return resolveCallSite(env, at, { ...withElement, ...(through.length === 0 ? {} : { through }) }, names, false, depth + 1);
}

/**
 * `method` called on a field of the class, read as called on the call the
 * field was set from (`this.a.m()` as `this.make(new X()).m()`). Only a call
 * written on `this`, or a call of a function by a bare name (s57): any other
 * name in a field's initializer is read in the class's scope, which is not the
 * scope of the method the call is in.
 */
function resolveFieldSource(env: LocalTypeEnvironment, site: CallSite, value: SyntaxNode, method: string, names: ScopeNames): ResolvedCall | null {
  const parsed = parseReceiver(unwrapValue(value), method);
  if (parsed === null) return null;
  // A call of a function (`= make()`) is read as the same call held in a local
  // constant is (`resolveReturned`, then the declared return type when the edge
  // is stored). `make` is read where the method calls, and a local or a
  // parameter of the method that shares the name is not the function the field
  // was set from: `resolveName` returns null for both. `this` has to be the
  // class's (a nested function with its own `this` is not the object whose
  // field this is), and `(await this.f).m()` is not read, as for a constant
  // (D185): what `await` gives is not what the field holds when that has a `then`.
  if (parsed.returned === true) {
    const root = parsed.receiver;
    if (root === null || site.ownThis || isOnAnAwaited(site.call)) return null;
    // A name written in an argument (`keep(new X())`, `keep(x)`) is read where
    // the method calls, which is not the scope of the field's initializer.
    if (parsed.through?.some((step) => step.written?.some((argument) => argument !== null) === true) === true) return null;
    return resolveCallSite(env, site, parsed, names);
  }
  if (parsed.receiver?.split('.')[0] !== 'this') return null;
  // A call is a step of a chain, and a chain is never read through a field again.
  return resolveCallSite(env, site, parsed, names);
}

/** Whether `name` is declared by the same thing where it is read at `a` and at `b`. */
function isSameDeclaration(names: ScopeNames, name: string, a: SyntaxNode, b: SyntaxNode): boolean {
  const atA = visibleDeclaration(names.declarations, name, a);
  const atB = visibleDeclaration(names.declarations, name, b);
  if (atA === null || atB === null) return atA === atB;
  return atA.scope.startIndex === atB.scope.startIndex && atA.scope.endIndex === atB.scope.endIndex;
}

/**
 * The module an `import * as` bound `receiver`, when the name is that import
 * where it is written at `at`: not a local, a nested function's parameter, or
 * the scope's own parameter, and not `this` in a function of its own.
 */
function namespaceReceiver(env: LocalTypeEnvironment, site: CallSite, receiver: string, names: ScopeNames, at: SyntaxNode = site.call): string | undefined {
  const root = receiver.split('.')[0] ?? receiver;
  if (receiver !== root) return undefined;
  if (site.ownThis && root === 'this') return undefined;
  const isShadowed = visibleDeclaration(names.declarations, root, at) !== null || site.nestedParams.has(root) || names.ownParams.has(root);
  return isShadowed ? undefined : env.namespaceModule(root);
}

/** `resolveCallSite` for the receiver as the existing rules read it, before any chain. */
function resolveReceiver(
  env: LocalTypeEnvironment,
  site: CallSite,
  parsed: ParsedCallee,
  names: ScopeNames,
  isConstruction: boolean,
  depth = 0,
): ResolvedCall | null {
  const { receiver, method } = parsed;
  if (parsed.constructed !== undefined) return methodOfConstructed(parsed.constructed, method, names, env, site);
  if (receiver === null) return resolveName(env, method, site.call, names);
  // `a[i].m()` and `for (const x of xs) x.m()`: a call on the element type the
  // array's annotation writes (R-27). A local or a nested function's parameter
  // of that name is not the binding, and `this` inside a nested function is
  // that function's.
  if (parsed.element === true) {
    const root = receiver.split('.')[0] ?? receiver;
    if (site.ownThis && root === 'this') return null;
    if (visibleDeclaration(names.declarations, root, site.call) !== null || site.nestedParams.has(root)) return null;
    return env.resolveElementCall(receiver, method);
  }

  const root = receiver.split('.')[0] ?? receiver;
  if (site.ownThis && (root === 'this' || root === 'super')) return null;
  const declared = visibleDeclaration(names.declarations, root, site.call);
  // `ns.f()` and `new ns.C()` through `import * as ns` name `f` and `C` of the
  // module, as a named import of them would. A local or a parameter called
  // `ns` is not the namespace.
  const namespaceModule = namespaceReceiver(env, site, receiver, names);
  if (namespaceModule !== undefined) return { callee: method, resolution: 'import', importModule: namespaceModule };
  // `new a.B()` is read through a namespace and through nothing else: the
  // rules below are for a method called on `a`, which `B` is not.
  if (isConstruction) return null;
  if (declared !== null && !declared.isNestedParam) {
    if (receiver !== root) return null;
    // A local is what its declaration made it: a name of a module, an instance
    // of the class it was constructed from, or nothing this resolver can name.
    if (declared.imported !== null) {
      return { callee: `${declared.imported.exported}.${method}`, resolution: 'static_method', importModule: declared.imported.module };
    }
    if (declared.constructed !== null) return methodOfConstructed(declared.constructed, method, names, env, site);
    // `(await t).m()` is not read through a constant: what `await` gives is
    // not what the constant holds when that has a `then` (D185).
    return declared.from === undefined || isOnAnAwaited(site.call) ? null : resolveLocalSource(env, site, declared.from, method, names, depth);
  }
  if (site.nestedParams.has(root)) {
    const type = site.nestedParams.get(root) ?? null;
    if (type === null) {
      // A parameter whose type the declaration of another file writes: the
      // call is placed from that file's row when the edge is stored (R-25).
      const callback = receiver === root ? site.callbackParameters.get(root) : undefined;
      return callback === undefined ? null : { callee: `${root}.${method}`, resolution: 'parameter_type', callback };
    }
    return receiver !== root ? null : { callee: `${type}.${method}`, resolution: 'parameter_type' };
  }
  // A name destructured in the scope's own parameter list is a member of what
  // the parameter is annotated with.
  const source = receiver === root ? names.paramSources.get(root) : undefined;
  if (source !== undefined) {
    if (isOnAnAwaited(site.call)) return null;
    return { callee: `${source.type}.${method}`, resolution: 'parameter_type', through: source.path.map((member) => ({ member })) };
  }
  const resolved = env.resolveCall(receiver, method);
  // The scope's own parameter has the type it is annotated with. With none,
  // it is not the class of the same name.
  if (resolved?.resolution === 'static_method' && names.ownParams.has(root)) return null;
  return resolved;
}

/**
 * `method` of the class a `new` constructed. The class is the name as the
 * `new` reads it, which a local or a parameter can be (D123). A name the file
 * does not know is kept: whether it is a class is settled when the edge is
 * stored. One named through `import * as ns` is placed in the namespace's
 * module (R-24).
 */
function methodOfConstructed(construction: Construction, method: string, names: ScopeNames, env: LocalTypeEnvironment, site: CallSite): ResolvedCall | null {
  const { className, at, qualifier } = construction;
  if (qualifier !== undefined) {
    const module = namespaceReceiver(env, site, qualifier, names, at);
    return module === undefined ? null : { callee: `${className}.${method}`, resolution: 'new_expression', importModule: module };
  }
  const classDeclared = visibleDeclaration(names.declarations, className, at);
  if (classDeclared !== null && classDeclared.imported !== null) {
    return { callee: `${classDeclared.imported.exported}.${method}`, resolution: 'new_expression', importModule: classDeclared.imported.module };
  }
  return classDeclared !== null || names.ownParams.has(className) ? null : { callee: `${className}.${method}`, resolution: 'new_expression' };
}

/**
 * What a bare name is where it is written at `at`: a name of the module a
 * dynamic import in sight took it from, or an import or declaration of the
 * file. Null for any other local and for a parameter, whatever import shares
 * the name.
 */
function resolveName(env: LocalTypeEnvironment, name: string, at: SyntaxNode, names: ScopeNames): ResolvedCall | null {
  const declared = visibleDeclaration(names.declarations, name, at);
  if (declared !== null) {
    return declared.imported === null
      ? null
      : { callee: declared.imported.exported, resolution: 'import', importModule: declared.imported.module };
  }
  return names.ownParams.has(name) ? null : env.resolveCall(null, name);
}

/** A call as it is written: the method, and what it is called on. */
interface ParsedCallee {
  readonly receiver: string | null;
  readonly method: string;
  /** Set when the method is called on a `new X()` written in its place. */
  readonly constructed?: Construction;
  /** The members read between the receiver and the method (`b` in `a.b.m()`). */
  readonly through?: readonly ParsedStep[];
  /** The receiver is a function, called: `through` begins with what it returns. */
  readonly returned?: true;
  /** The call is on an element of `receiver`, which is an array (`a[i].m()`, R-27). */
  readonly element?: true;
}

/** A step of a chain as it is written, before the names in its call are read. */
interface ParsedStep extends ChainStep {
  /** On a called step: the node at each position of the call that is a bare name, `new` of one or a call, and null for any other. */
  readonly written?: readonly (SyntaxNode | null)[];
}

/**
 * The arguments of `call` written as a bare name, as `new` of one
 * (`new X(…)`) or as a call, by position. Null when the call says its type arguments
 * (what it returns is then what they say, not what it is given), when an
 * argument is a spread (the positions after it are not the ones written),
 * and when no argument is one of the two.
 */
function namesWrittenIn(call: SyntaxNode): readonly (SyntaxNode | null)[] | null {
  const list = call.childForFieldName('arguments');
  if (list === null || nodeType(list) !== 'arguments' || call.childForFieldName('type_arguments') !== null) return null;
  const written = typesIn(list);
  if (written.some((argument) => nodeType(argument) === 'spread_element')) return null;
  const names = written.map((argument) => (nodeType(argument) === 'identifier' || nodeType(argument) === 'call_expression' || constructedNameOf(argument) !== null ? argument : null));
  return names.some((name) => name !== null) ? names : null;
}

/** The bare name `argument` constructs (`X` of `new X(…)`), and null for any other expression. */
function constructedNameOf(argument: SyntaxNode): SyntaxNode | null {
  if (nodeType(argument) !== 'new_expression') return null;
  const constructor = argument.childForFieldName('constructor');
  return constructor !== null && nodeType(constructor) === 'identifier' ? constructor : null;
}

/**
 * A step with the names in its call read where they are written: one the file
 * imports by the import (a name taken from `await import()` among them), and
 * one that is no local and no parameter by its name, which the file may declare. Whether it is a class is settled when the
 * edge is stored.
 */
function withArgumentsRead(env: LocalTypeEnvironment, site: CallSite, step: ParsedStep, names: ScopeNames, depth: number): ChainStep {
  const { written, ...read } = step;
  if (written === undefined) return read;
  const args = written.map((node): StepArgument | null => {
    if (node === null) return null;
    if (nodeType(node) === 'call_expression') return calledArgument(env, site, node, names, depth);
    const constructed = constructedNameOf(node);
    const name = constructed ?? node;
    const how = constructed === null ? {} : { constructed: true as const };
    const declared = visibleDeclaration(names.declarations, name.text, name);
    if (declared !== null) return declared.imported === null ? null : { name: declared.imported.exported, importModule: declared.imported.module, ...how };
    return names.ownParams.has(name.text) ? null : { name: name.text, ...how };
  });
  return args.some((argument) => argument !== null) ? { ...read, args } : read;
}

/** What a call written as an argument is asked for, to read it as the receiver of a call is read. No method has this name. */
const OF_THE_VALUE = '';

/**
 * A call written as an argument, as the chain a method called on it would be
 * placed through (`m.make()` as the receiver of `m.make().x()`). Null when a
 * name it starts at is another declaration's where the call around it is read
 * from: a constant's initializer read from a nested function with a
 * parameter of the name, and anything but `this` in a field's initializer,
 * which is in the class's scope and not the method's. Every name reached from
 * it is held to the place the chain is read from, `site.call`, as a
 * constant's are (D213). `depth` is the constants followed so far, so that one
 * set from itself comes to an end.
 */
function calledArgument(env: LocalTypeEnvironment, site: CallSite, call: SyntaxNode, names: ScopeNames, depth: number): StepArgument | null {
  // A constant read in several arguments is read once for each, and each of
  // those reads its own arguments again, so what one call carries grows as the
  // arguments to the power of the constants: four constants of twenty
  // arguments each were 14.7 s for one call (D214). A call site reads so many
  // and no more; past that an argument is carried as nothing, which is no edge.
  const read = calledArgumentsRead.get(site) ?? 0;
  if (read >= MAX_CALLED_ARGUMENTS) return null;
  calledArgumentsRead.set(site, read + 1);
  return readCalledArgument(env, site, call, names, depth);
}

/** How many calls given as arguments a call site reads, at most, one inside or set from another included. */
const MAX_CALLED_ARGUMENTS = 64;

/** How many calls given as arguments each call site has read. */
const calledArgumentsRead = new WeakMap<CallSite, number>();

/** `calledArgument`, past its count. */
function readCalledArgument(env: LocalTypeEnvironment, site: CallSite, call: SyntaxNode, names: ScopeNames, depth: number): StepArgument | null {
  const parsed = parseReceiver(call, OF_THE_VALUE);
  if (parsed === null) return null;
  const root = parsed.receiver?.split('.')[0];
  if (root !== 'this' && (isInAFieldInitializer(call) || (root !== undefined && !isSameDeclaration(names, root, call, site.call)))) return null;
  const resolved = resolveCallSite(env, site, parsed, names, false, depth);
  if (resolved === null || resolved.through === undefined) return null;
  return {
    name: resolved.callee.slice(0, resolved.callee.length - OF_THE_VALUE.length - 1),
    ...(resolved.importModule === undefined ? {} : { importModule: resolved.importModule }),
    called: {
      resolution: resolved.resolution,
      through: resolved.through,
      ...(names.isStaticScope && OWN_CLASS_RESOLUTIONS.has(resolved.resolution) ? { inStaticMethod: true as const } : {}),
    },
  };
}

/** Whether `node` is written in the initializer of a class field and in no function inside it. */
function isInAFieldInitializer(node: SyntaxNode): boolean {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (NESTED_FUNCTION_TYPES.has(nodeType(at))) return false;
    if (nodeType(at) === 'public_field_definition') return true;
  }
  return false;
}

/**
 * The class a `new` expression names: a bare callee for `new X()`, `B` on the
 * receiver `a` for `new a.B()`, and null for anything else.
 */
function parseConstructed(expr: SyntaxNode): ParsedCallee | null {
  const ctor = expr.childForFieldName('constructor') ?? nodeNamedChildren(expr)[0] ?? null;
  if (ctor === null) return null;
  if (nodeType(ctor) === 'identifier') return { receiver: null, method: ctor.text };
  if (nodeType(ctor) !== 'member_expression') return null;
  const object = ctor.childForFieldName('object');
  const property = ctor.childForFieldName('property')?.text;
  if (object === null || property === undefined || nodeType(object) !== 'identifier') return null;
  return { receiver: object.text, method: property };
}

/** Extract `{ receiver, method }` from a call expression, or null if unhandled. */
function parseCallee(call: SyntaxNode): ParsedCallee | null {
  const written = call.childForFieldName('function') ?? nodeNamedChildren(call)[0] ?? null;
  if (written === null) return null;
  // tree-sitter-typescript 0.23.2 reads `await f<T>(x)` as `(await f)<T>(x)`,
  // so the function of the call is the await expression (D103). A written
  // `(await f)(x)` is a parenthesized expression and does not come here.
  const fn = nodeType(written) === 'await_expression' ? (nodeNamedChildren(written)[0] ?? null) : written;
  if (fn === null) return null;

  if (nodeType(fn) === 'identifier') {
    return { receiver: null, method: fn.text };
  }
  if (nodeType(fn) === 'member_expression') {
    const method = fn.childForFieldName('property')?.text ?? null;
    const objectNode = fn.childForFieldName('object');
    if (method === null || objectNode === null) return null;
    return parseReceiver(objectNode, method);
  }
  return null;
}

/** `method` called on the expression `objectNode`, as `parseCallee` reads what is before the dot. */
function parseReceiver(objectNode: SyntaxNode, method: string): ParsedCallee | null {
  // `new X().m()` and `(new X()).m()`: the receiver has no name, and is an `X`.
  const constructed = constructionIn(nodeType(objectNode) === 'parenthesized_expression' && !isJsDocCast(objectNode) ? (nodeNamedChildren(objectNode)[0] ?? null) : objectNode);
  if (constructed !== null) return { receiver: null, method, constructed };
  const receiver = receiverString(objectNode);
  if (receiver !== null) return { receiver, method };
  return parseChain(objectNode, method);
}

/**
 * `(x)` and `x!` read as `x`, except brackets that are a JSDoc cast, which
 * stay: they are not read as the expression they hold, so nothing can start
 * a chain at them (D188).
 */
function unwrapValue(node: SyntaxNode): SyntaxNode {
  const t = nodeType(node);
  if (isJsDocCast(node)) return node;
  const inner = t === 'parenthesized_expression' || t === 'non_null_expression' ? nodeNamedChildren(node)[0] : undefined;
  return inner === undefined ? node : unwrapValue(inner);
}

/**
 * The trees of JavaScript files, noted by `extractEdges`. Whether brackets are
 * a cast depends on the language, which the parse tree does not carry (the
 * TypeScript grammar reads both); a WeakSet leaves the readers below their
 * argument lists and holds nothing past the tree.
 */
const javaScriptTrees = new WeakSet<Tree>();

const JSDOC_CAST = /@(?:type|satisfies)\b/;

/**
 * Whether `node` is brackets that a JSDoc `@type` or `@satisfies` comment
 * precedes in a JavaScript file, where that is a cast and the expression has
 * the type the comment says. In a TypeScript file the compiler ignores the
 * comment, so the brackets are read through. The comment is a sibling of the brackets, or of the
 * node that begins with them (`/** @type {T} *\/ (a).b()` as a statement has
 * it before the statement). Any comment with the tag counts, and the type it
 * names is not read: no edge is better than one to the class of `a`.
 */
/**
 * The name a TypeScript cast states, for `const x = e as C` (R-21): the type
 * node the grammar writes last, when it is a single identifier that names
 * something. `as any`, `as unknown`, a primitive and a union state no one class,
 * and a qualified `ns.C` is a namespace rule rather than this one.
 */
function castTypeName(node: SyntaxNode): string | null {
  if (nodeType(node) !== 'as_expression') return null;
  const type = nodeNamedChildren(node)[nodeNamedChildren(node).length - 1];
  if (type === undefined || nodeType(type) !== 'type_identifier') return null;
  // A type parameter, or a type a block around declares, is not the file's of that name (D373).
  return UNCASTABLE_TYPES.has(type.text) || instanceNameOf(type, false) === null ? null : type.text;
}

/** The names a cast to them says nothing about what the value is a member of. */
const UNCASTABLE_TYPES: ReadonlySet<string> = new Set([
  'any', 'unknown', 'never', 'string', 'number', 'boolean', 'object', 'symbol', 'bigint',
  'void', 'undefined', 'null', 'Function', 'Object',
]);

function isJsDocCast(node: SyntaxNode): boolean {
  if (nodeType(node) !== 'parenthesized_expression' || !javaScriptTrees.has(node.tree)) return false;
  let at: SyntaxNode = node;
  while (at.previousSibling === null && at.parent !== null && at.parent.startIndex === at.startIndex) at = at.parent;
  const before = at.previousSibling;
  return before !== null && nodeType(before) === 'comment' && JSDOC_CAST.test(before.text);
}

/**
 * The receiver `a.b().c` of `a.b().c.m()` as what it starts at (a name, `this`,
 * a `new X()`) and the members read after it, each with whether it is called
 * and whether what it gives is awaited. Null when a step is computed (`a[k]`),
 * when what is called or awaited is not a member (`f().m()`, `a.b()().m()`,
 * `(await a).b.m()`), and when it starts at anything else.
 */
function parseChain(objectNode: SyntaxNode, method: string): ParsedCallee | null {
  const through: ParsedStep[] = [];
  let current = unwrapValue(objectNode);
  for (;;) {
    let node = current;
    let awaited = false;
    let called = false;
    let written: readonly (SyntaxNode | null)[] | null = null;
    if (nodeType(node) === 'await_expression') {
      const inner = nodeNamedChildren(node)[0];
      if (inner === undefined) return null;
      awaited = true;
      node = unwrapValue(inner);
    }
    if (nodeType(node) === 'call_expression') {
      let fn = node.childForFieldName('function');
      // `await a.b<T>()` is read by the grammar as `(await a.b)<T>()` (D103).
      // The `await` is on everything up to the parenthesis that closes it:
      // this call when that is the next thing, the whole statement when there
      // is none in the chain, and a later step otherwise, which is not read.
      if (fn !== null && nodeType(fn) === 'await_expression' && !awaited) {
        const closing = closingParenthesisIn(node, objectNode);
        if (closing !== null && closing !== node.parent) return null;
        awaited = closing !== null;
        fn = nodeNamedChildren(fn)[0] ?? null;
      }
      if (fn === null) return null;
      called = true;
      written = namesWrittenIn(node);
      node = fn;
    }
    if (nodeType(node) !== 'member_expression') {
      // `f()` and `await f()`: the chain starts at what the function returns.
      if (called && nodeType(node) === 'identifier') {
        through.unshift({ member: RETURNED, called: true, ...(awaited ? { awaited: true as const } : {}), ...(written === null ? {} : { written }) });
        return { receiver: node.text, method, through, returned: true };
      }
      // Anything else called or awaited that is no member leaves `current` at
      // the call or the `await`, which the chain cannot start at.
      break;
    }
    const object = node.childForFieldName('object');
    const property = node.childForFieldName('property');
    if (object === null || property === null || !WRITTEN_MEMBER_NAMES.has(nodeType(property))) return null;
    through.unshift({ member: property.text, ...(called ? { called: true as const } : {}), ...(awaited ? { awaited: true as const } : {}), ...(written === null ? {} : { written }) });
    current = unwrapValue(object);
  }
  // `a[i].m()`: the receiver is an element of what `a` is, and the members
  // read above the subscript are the chain that follows it (R-27).
  const element = elementReceiverOf(current);
  if (element !== null) return { receiver: element, method, element: true, ...(through.length === 0 ? {} : { through }) };
  if (through.length === 0) return null;
  const constructed = constructionIn(current);
  if (constructed !== null) return { receiver: null, method, constructed, through };
  const t = nodeType(current);
  return t === 'identifier' || t === 'this' ? { receiver: current.text, method, through } : null;
}

/** The array a subscript reads an element of (`a` in `a[i]`), as a receiver string. */
function elementReceiverOf(node: SyntaxNode): string | null {
  if (nodeType(node) !== 'subscript_expression') return null;
  const object = node.childForFieldName('object');
  return object === null ? null : receiverString(object);
}

/** The nearest parenthesized expression around `node` that is `within` or inside it, or null. */
function closingParenthesisIn(node: SyntaxNode, within: SyntaxNode): SyntaxNode | null {
  for (let at = node.parent; at !== null && at.startIndex >= within.startIndex && at.endIndex <= within.endIndex; at = at.parent) {
    if (nodeType(at) === 'parenthesized_expression') return at;
  }
  return null;
}

/**
 * Unwrap `(await x)` down to `x` for the receiver position (F3). Tree-sitter
 * parses `(await x).m()`'s object as `parenthesized_expression(
 * await_expression(x))` — verified via a tree-sitter S-expression dump
 * against `tree-sitter-typescript`'s current grammar. Only unwraps an
 * await specifically (not parens in general) — this is syntax unwrapping,
 * not type inference: `const y = await makeFoo(); y.bar()` still does not
 * resolve, per §10.3.1's "does NOT catch" list.
 */
function unwrapAwaitedReceiver(node: SyntaxNode): SyntaxNode {
  if (nodeType(node) !== 'parenthesized_expression') return node;
  const inner = nodeNamedChildren(node)[0];
  if (inner === undefined || nodeType(inner) !== 'await_expression') return node;
  const awaited = nodeNamedChildren(inner)[0];
  return awaited ?? node;
}

/** Stringify a member-expression receiver for the conservative resolver. */
function receiverString(objectNode: SyntaxNode): string | null {
  const node = unwrapAwaitedReceiver(objectNode);
  const t = nodeType(node);
  if (t === 'identifier') return node.text;
  // F4: bare `this`/`super` as the receiver — `this.foo()`/`super.foo()`.
  // The env bindings for these two literal strings are seeded per-method by
  // `emitClassEdges`; outside a class scope no binding exists and
  // `resolveCall` returns null, same as any other unbound receiver. Inside a
  // nested function with its own `this`, `resolveCallSite` refuses first.
  if (t === 'this') return 'this';
  if (t === 'super') return 'super';
  if (t === 'member_expression') {
    const inner = node.childForFieldName('object');
    const prop = node.childForFieldName('property')?.text ?? null;
    if (inner !== null && prop !== null && nodeType(inner) === 'this') return `this.${prop}`;
  }
  return null;
}

/** Name of a type reference node in a heritage clause. */
function typeRefName(typeRef: SyntaxNode): string | null {
  const t = nodeType(typeRef);
  if (t === 'type_identifier' || t === 'identifier') return typeRef.text;
  if (t === 'generic_type') {
    const name = typeRef.childForFieldName('name');
    return name !== null && nodeType(name) === 'nested_type_identifier' ? namespaceQualifiedName(name) : name?.text ?? null;
  }
  // `implements ns.I` and `interface J extends ns.I` are types; `class A extends
  // ns.B` is a value, read where no block or function can declare `ns` anew.
  if (t === 'nested_type_identifier') return namespaceQualifiedName(typeRef);
  if (t === 'member_expression') return isOutsideEveryScope(typeRef) ? namespaceQualifiedName(typeRef) : null;
  return null;
}

/**
 * Joins the namespace and the type of a name written `ns.T`, in the name the
 * extractor carries for it: `ns::T`. No identifier holds it, so no other record
 * reads it as a name of its own, and `placedByImport` is the one place that
 * splits it, into `T` and the module `ns` was imported from.
 */
const NAMESPACE_QUALIFIER = '::';

/**
 * `ns::T` for a type or a class parent written `ns.T` where `ns` is a
 * namespace import of the file (`import * as ns from`), and null for any other
 * qualified name: a namespace the file declares, `a.b.T`, a name imported by
 * name that is itself a namespace another module exports (`export * as ns`),
 * and a `ns` that a block around redeclares (see `isNamespaceShadowed`).
 */
function namespaceQualifiedName(node: SyntaxNode): string | null {
  const isType = nodeType(node) === 'nested_type_identifier';
  const qualifier = node.childForFieldName(isType ? 'module' : 'object');
  const name = node.childForFieldName(isType ? 'name' : 'property');
  if (qualifier === null || name === null || nodeType(qualifier) !== 'identifier') return null;
  let root = node;
  while (root.parent !== null) root = root.parent;
  if (!namespaceImportModules(nodeNamedChildren(root)).has(qualifier.text) || isNamespaceShadowed(node, qualifier.text)) return null;
  return `${qualifier.text}${NAMESPACE_QUALIFIER}${name.text}`;
}

/**
 * Whether a block around `at` declares something of the name `name` that can
 * be a namespace: a `namespace`, a class or an enum. Each is visible in the
 * whole of its block, before its declaration too.
 */
function isNamespaceShadowed(at: SyntaxNode, name: string): boolean {
  for (let node = at.parent; node !== null; node = node.parent) {
    if (!BLOCK_SCOPE_TYPES.has(nodeType(node))) continue;
    const statements = nodeNamedChildren(node).flatMap((child) => (nodeType(child) === 'switch_case' || nodeType(child) === 'switch_default' ? nodeNamedChildren(child) : [child]));
    for (const statement of statements) {
      const declared = nodeType(statement) === 'export_statement' ? statement.childForFieldName('declaration') ?? statement : statement;
      const t = nodeType(declared);
      const declares = LOCAL_TYPE_DECLARATION_TYPES.has(t) || t === 'internal_module' || t === 'module' || t === 'import_alias';
      const declaredName = t === 'import_alias' ? findChildByType(declared, 'identifier')?.text : declared.childForFieldName('name')?.text;
      if (declares && declaredName?.split('.')[0] === name) return true;
    }
  }
  return false;
}

/** Whether `at` is written outside every function and block: where only the file's own imports and declarations are in reach. */
function isOutsideEveryScope(at: SyntaxNode): boolean {
  for (let node = at.parent; node !== null; node = node.parent) {
    if (NESTED_FUNCTION_TYPES.has(nodeType(node)) || BLOCK_SCOPE_TYPES.has(nodeType(node))) return false;
  }
  return true;
}

/**
 * The class an annotated node holds an instance of, read as `classSideOf`
 * reads a type: `X`, `X | null`, `Readonly<X>`, a type parameter constrained
 * to `X`. Null for a union of two, for `typeof X`, and for a name that is a
 * type declared in a block around it, which is not the file's declaration of
 * that name (D169).
 */
function annotationTypeName(node: SyntaxNode): string | null {
  return instanceNameIn(findChildByType(node, 'type_annotation'));
}

/** `annotationTypeName` for the annotation itself, which a return type is too. */
function instanceNameIn(annotation: SyntaxNode | null, readsConstraint = true): string | null {
  return instanceNameOf(annotation === null ? undefined : typesIn(annotation)[0], readsConstraint);
}

/**
 * The element of an array type written `T[]`, `readonly T[]`, `Array<T>` or
 * `ReadonlyArray<T>`, when `T` names one class: what `a[i]` and a for-of
 * variable over `a` are (R-27). A union or a nested array names no one class,
 * and a primitive or a type parameter names nothing a file declares.
 */
function elementTypeOf(annotation: SyntaxNode | null): string | null {
  if (annotation === null || nodeType(annotation) !== 'type_annotation') return null;
  return elementNameOf(typesIn(annotation)[0]);
}

function elementNameOf(written: SyntaxNode | undefined): string | null {
  if (written === undefined) return null;
  const t = nodeType(written);
  if (t === 'readonly_type') return elementNameOf(typesIn(written)[0]);
  if (t === 'array_type') return instanceNameOf(typesIn(written)[0], false);
  if (t !== 'generic_type') return null;
  const name = written.childForFieldName('name')?.text;
  const args = written.childForFieldName('type_arguments');
  if (name === undefined || args === null || (name !== 'Array' && name !== 'ReadonlyArray')) return null;
  const only = typesIn(args);
  return only.length === 1 ? instanceNameOf(only[0], false) : null;
}

/**
 * The one class a `Promise<X>` annotation holds, which `.then`'s callback is
 * given, or null (P). A promise of a union, of an array or of nothing names no
 * one class, and a file that declares or imports its own `Promise` is read by
 * that declaration instead (`promisedBy` answers null).
 */
function promiseValueOf(annotation: SyntaxNode | null): string | null {
  if (annotation === null || nodeType(annotation) !== 'type_annotation') return null;
  const written = typesIn(annotation)[0];
  const value = written === undefined ? null : promisedBy(written);
  if (value === null) return null;
  const name = instanceNameOf(value, false);
  return name === null || name.includes(UNION_SEPARATOR) ? null : name;
}

/** `instanceNameIn` for the type itself. */
function instanceNameOf(type: SyntaxNode | undefined, readsConstraint: boolean): string | null {
  // `typeof X` is the class and not an instance: a binding has no side to say so.
  const named = type === undefined ? null : classSideOf(type, null, 0, readsConstraint);
  if (type === undefined || named === null || named.side !== 'instance') return null;
  return named.name.split(UNION_SEPARATOR).some((name) => isDeclaredInABlock(type, name)) ? null : named.name;
}

/**
 * The node types of a member name that is written out, not computed or quoted.
 * A member under another kind of name has no stored type; the class lists it
 * among its fields all the same (`fieldNameOf`), which is what stops a walk.
 */
const WRITTEN_MEMBER_NAMES = new Set(['property_identifier', 'private_property_identifier', 'identifier']);

/** What a member's annotation says it is, as a `TYPED_AS` record holds it. */
interface DeclaredType {
  /** The one type named, or null when the type is written `this`. */
  readonly name: string | null;
  readonly awaited: boolean;
  /** The parts of an intersection after the first, in the order written. */
  readonly more: readonly string[];
}

/**
 * The one type an annotation names for a value read from outside the
 * declaration, looked for inside `Promise<…>` too. Null for a union of two,
 * an array, a type parameter, a type predicate, and `Promise` when the file
 * declares or imports a type of that name.
 */
function declaredTypeIn(annotation: SyntaxNode | null): DeclaredType | null {
  if (annotation === null || nodeType(annotation) !== 'type_annotation') return null;
  const written = typesIn(annotation)[0];
  if (written === undefined) return null;
  const promised = promisedBy(written);
  const type = promised ?? written;
  if (nodeType(type) === 'this_type') return { name: null, awaited: promised !== null, more: [] };
  const name = instanceNameOf(type, false);
  if (name === null || name.includes(UNION_SEPARATOR)) return null;
  const [first, ...later] = intersectionPartsOf(type);
  // `Omit<X, 'm'> & Y`: `m` is then `Y`'s, and `X` is the one it is not.
  if (first !== undefined && later.length > 0 && leavesMembersOut(first)) return null;
  // What a promise gives is read by its first part, as before.
  return { name, awaited: promised !== null, more: promised === null ? namedUpToTheFirstUnread(later) : [] };
}

/** The parts of `A & (B & C)`, in the order written: an intersection in parentheses is its parts. One type is itself. */
function intersectionPartsOf(type: SyntaxNode): SyntaxNode[] {
  const t = nodeType(type);
  if (t === 'parenthesized_type') {
    const [inner, ...others] = typesIn(type);
    return inner !== undefined && others.length === 0 ? intersectionPartsOf(inner) : [type];
  }
  return t === 'intersection_type' ? membersOf(type).flatMap(intersectionPartsOf) : [type];
}

/**
 * Whether `type` is `any` or `never`, or writes a member out with one of them
 * as its type (`{ tool: any }`, `Required<{ tool: never }>`), anywhere in it.
 * An intersection with such a member has `any` or `never` for it, which
 * names no class.
 */
function typesAMemberAsNothing(type: SyntaxNode): boolean {
  if (nodeType(type) === 'predefined_type') return type.text === 'any' || type.text === 'never';
  return nodeNamedChildren(type).some(typesAMemberAsNothing);
}

/** Whether `type` is, or is a `Readonly`/`Partial`-style wrapper of, a `Pick<…>` or `Omit<…>`. */
function dropsMembers(type: SyntaxNode): boolean {
  const t = nodeType(type);
  if (t === 'parenthesized_type') return typesIn(type).some(dropsMembers);
  if (t !== 'generic_type') return false;
  if (leavesMembersOut(type)) return true;
  const name = type.childForFieldName('name');
  const typeArguments = type.childForFieldName('type_arguments');
  const isTheLibrarys = name !== null && typeParameterAround(name, name.text) === null && !isTypeNameOfFile(name, name.text);
  return isTheLibrarys && SAME_MEMBERS_WRAPPERS.has(name.text) && typeArguments !== null && typesIn(typeArguments).slice(0, 1).some(dropsMembers);
}

/** Whether `type` is the library's `Pick<…>` or `Omit<…>`, which has some of the members of the type it names and not others. */
function leavesMembersOut(type: SyntaxNode): boolean {
  if (nodeType(type) !== 'generic_type') return false;
  const name = type.childForFieldName('name');
  return name !== null && (name.text === 'Pick' || name.text === 'Omit') && typeParameterAround(name, name.text) === null && !isTypeNameOfFile(name, name.text);
}

/**
 * The one type each of the parts of an intersection after the first names, up
 * to the first that names none or leaves members out: an object type, a
 * union, a type parameter, `Omit<…>`. A method a part after that declares may
 * be that part's own, which has no row.
 */
function namedUpToTheFirstUnread(parts: readonly SyntaxNode[]): string[] {
  const named: string[] = [];
  for (const part of parts) {
    const name = leavesMembersOut(part) ? null : instanceNameOf(part, false);
    if (name === null || name.includes(UNION_SEPARATOR)) break;
    named.push(name);
  }
  return named;
}

/** `X` of the library's `Promise<X>`, or null for any other type. */
function promisedBy(type: SyntaxNode): SyntaxNode | null {
  if (nodeType(type) !== 'generic_type') return null;
  const name = type.childForFieldName('name');
  const typeArguments = type.childForFieldName('type_arguments');
  if (name === null || name.text !== 'Promise' || typeArguments === null) return null;
  if (typeParameterAround(name, name.text) !== null || isTypeNameOfFile(name, name.text)) return null;
  const [only, ...others] = typesIn(typeArguments);
  return only === undefined || others.length > 0 ? null : only;
}

/** How many aliases one inside another are read for a parameter that takes a constructor. */
const MAX_CONSTRUCTOR_ALIASES = 4;

/**
 * Whether `type` is a constructor of the type parameter `parameter` and of
 * nothing else: `new (…) => T`, the same with `abstract`, a union of those,
 * and a type alias of the file that is one of those of its own one
 * parameter, applied to `T`. An alias of another file is not read.
 */
function constructsOnly(type: SyntaxNode, parameter: string, depth = 0): boolean {
  const t = nodeType(type);
  if (t === 'parenthesized_type') {
    const [inner, ...others] = typesIn(type);
    return inner !== undefined && others.length === 0 && constructsOnly(inner, parameter, depth);
  }
  if (t === 'union_type') {
    const members = membersOf(type);
    return members.length > 0 && members.every((member) => constructsOnly(member, parameter, depth));
  }
  if (t === 'constructor_type') {
    // `new <T>() => T` constructs a `T` of its own, and `new (inner: T) => T`
    // says `T` twice: what the class takes is then read for it as well.
    const made = type.childForFieldName('type');
    const taken = type.childForFieldName('parameters');
    if (made === null || nodeType(made) !== 'type_identifier' || made.text !== parameter) return false;
    return findChildByType(type, 'type_parameters') === null && (taken === null || !namesTheType(taken, parameter));
  }
  if (t !== 'generic_type' || depth >= MAX_CONSTRUCTOR_ALIASES) return false;
  const name = type.childForFieldName('name');
  const typeArguments = type.childForFieldName('type_arguments');
  if (name === null || nodeType(name) !== 'type_identifier' || typeArguments === null) return false;
  const [only, ...others] = typesIn(typeArguments);
  if (only === undefined || others.length > 0 || nodeType(only) !== 'type_identifier' || only.text !== parameter) return false;
  if (typeParameterAround(name, name.text) !== null || isDeclaredInABlock(name, name.text)) return false;
  const alias = aliasOfFile(type, name.text);
  const aliasParameters = alias === null ? null : findChildByType(alias, 'type_parameters');
  const value = alias?.childForFieldName('value') ?? null;
  const [own, ...more] = aliasParameters === null ? [] : typesIn(aliasParameters);
  const ownName = own?.childForFieldName('name')?.text;
  return value !== null && ownName !== undefined && more.length === 0 && constructsOnly(value, ownName, depth + 1);
}

/** The one type alias called `name` that the file of `at` declares at top level, or null when it has none or two declarations of the name. */
function aliasOfFile(at: SyntaxNode, name: string): SyntaxNode | null {
  let root = at;
  while (root.parent !== null) root = root.parent;
  const declared = nodeNamedChildren(root)
    .map((statement) => topLevelDeclaration(statement))
    .filter((declaration): declaration is SyntaxNode => declaration !== null && declaration.childForFieldName('name')?.text === name && LOCAL_TYPE_DECLARATION_TYPES.has(nodeType(declaration)));
  const [only, ...others] = declared;
  return only !== undefined && others.length === 0 && nodeType(only) === 'type_alias_declaration' ? only : null;
}

/** The argument of a call that says what the call returns. */
interface ReturnedArgument {
  /** Counted from 0, a `this` parameter not counted. */
  readonly position: number;
  /**
   * Null when the parameter takes a constructor of the type returned, or the
   * type returned itself. Else the generic type the parameter is declared
   * with, and which of its type arguments is the type returned.
   */
  readonly carried: CarriedType | null;
  /** The parameter is declared as the type returned and nothing else (`o: T`): the call returns what it is given. */
  readonly itself: boolean;
  /** The type returned is `InstanceType` of the parameter's (`instanceTypeArgumentOf`): the one form read beside other signatures. */
  readonly ofInstanceType?: true;
}

/** A generic type written with a type parameter as one of its type arguments. */
interface CarriedType {
  readonly type: string;
  /** The position of the type parameter among the type arguments, from 0. */
  readonly at: number;
}

/**
 * The argument that says what calling `fn` returns: `fn` declares its return
 * type as one of its own type parameters `T`, one parameter takes a
 * constructor of `T` (`constructsOnly`), a generic type of `T`
 * (`carriedIn`) or `T` itself, and `T` is written nowhere else in the
 * parameter list: not
 * in another parameter's annotation or default value, and not in a `this`
 * parameter, which reads `T` from what the method is called on (D194). Null
 * for any other function.
 */
function returnedArgumentOf(fn: SyntaxNode): ReturnedArgument | null {
  const returned = declaredReturnOf(fn);
  const typeParameters = findChildByType(fn, 'type_parameters');
  const params = fn.childForFieldName('parameters');
  if (returned === null || nodeType(returned) !== 'type_identifier' || typeParameters === null || params === null) return null;
  const parameter = returned.text;
  if (!typesIn(typeParameters).some((each) => each.childForFieldName('name')?.text === parameter)) return null;
  let found: ReturnedArgument | null = null;
  let position = 0;
  for (const param of typesIn(params)) {
    const pattern = param.childForFieldName('pattern');
    const isThis = pattern !== null && nodeType(pattern) === 'this';
    const annotation = findChildByType(param, 'type_annotation');
    const type = annotation === null ? undefined : typesIn(annotation)[0];
    const constructs = type !== undefined && !isThis && constructsOnly(type, parameter);
    const carried = type !== undefined && !isThis && !constructs ? carriedIn(type, parameter) : null;
    const itself = type !== undefined && !isThis && nodeType(type) === 'type_identifier' && type.text === parameter;
    if (constructs || carried !== null || itself) {
      if (found !== null) return null;
      found = { position, carried, itself };
    } else if (namesTheType(param, parameter)) return null;
    // A `this` parameter takes no argument.
    if (!isThis) position += 1;
  }
  return found ?? instanceTypeArgumentOf(fn);
}

/**
 * The argument that says what calling `fn` returns when `fn` is declared as
 * vscode's `createInstance` is: `f<C extends new (…) => unknown, R extends
 * InstanceType<C>>(ctor: C, …): R`. The type returned is a type parameter
 * that no parameter names (`returnedArgumentOf` asks here only then), so it
 * is its constraint, the instance type of the class given. `C` is the annotation of one parameter and is written in no
 * other, except inside `ConstructorParameters<…>`, which says what the rest
 * of the call is given and not what `C` is (s44: the compiler types all 2,987
 * such calls in vscode as the class given). Null for any other function.
 */
function instanceTypeArgumentOf(fn: SyntaxNode): ReturnedArgument | null {
  const returned = declaredReturnOf(fn);
  const typeParameters = findChildByType(fn, 'type_parameters');
  const params = fn.childForFieldName('parameters');
  if (returned === null || nodeType(returned) !== 'type_identifier' || typeParameters === null || params === null) return null;
  const constraintOf = (name: string): SyntaxNode | null => {
    const constraint = typesIn(typeParameters).find((each) => each.childForFieldName('name')?.text === name)?.childForFieldName('constraint') ?? null;
    return constraint === null ? null : typesIn(constraint)[0] ?? null;
  };
  // A default is what the compiler takes for a type parameter nothing infers.
  if ((typesIn(typeParameters).find((each) => each.childForFieldName('name')?.text === returned.text)?.childForFieldName('value') ?? null) !== null) return null;
  const made = constraintOf(returned.text);
  const library = made !== null && nodeType(made) === 'generic_type' ? made.childForFieldName('name') : null;
  const madeFrom = made?.childForFieldName('type_arguments') ?? null;
  if (library === null || madeFrom === null || library.text !== 'InstanceType' || isTypeNameOfFile(library, library.text)) return null;
  const [only, ...others] = typesIn(madeFrom);
  if (only === undefined || others.length > 0 || nodeType(only) !== 'type_identifier') return null;
  const taken = constraintOf(only.text);
  if (taken === null || nodeType(taken) !== 'constructor_type') return null;
  let found: ReturnedArgument | null = null;
  let position = 0;
  for (const param of typesIn(params)) {
    const pattern = param.childForFieldName('pattern');
    const isThis = pattern !== null && nodeType(pattern) === 'this';
    const annotation = findChildByType(param, 'type_annotation');
    const type = annotation === null ? undefined : typesIn(annotation)[0];
    if (!isThis && type !== undefined && nodeType(type) === 'type_identifier' && type.text === only.text) {
      if (found !== null) return null;
      found = { position, carried: null, itself: false, ofInstanceType: true };
    } else if (namesOutsideConstructorParameters(param, only.text)) return null;
    if (!isThis) position += 1;
  }
  return found;
}

/** Whether `name` is written as a type in `node` anywhere but inside `ConstructorParameters<…>`. */
function namesOutsideConstructorParameters(node: SyntaxNode, name: string): boolean {
  const generic = nodeType(node) === 'generic_type' ? node.childForFieldName('name') : null;
  if (generic !== null && generic.text === 'ConstructorParameters' && !isTypeNameOfFile(generic, generic.text)) return false;
  return (nodeType(node) === 'type_identifier' && node.text === name) || nodeNamedChildren(node).some((child) => namesOutsideConstructorParameters(child, name));
}

/** The parameters of `signature` that take an argument: a `this` parameter takes none. */
function takingOf(signature: SyntaxNode): SyntaxNode[] {
  const params = signature.childForFieldName('parameters');
  return (params === null ? [] : typesIn(params)).filter((param) => nodeType(param.childForFieldName('pattern') ?? param) !== 'this');
}

/**
 * Whether a call that gives a class at `position` cannot be a call of
 * `signature` by what the signature alone says: it has no parameter there,
 * and no rest parameter before.
 */
function leavesAClassTo(signature: SyntaxNode, position: number): boolean {
  const taking = takingOf(signature);
  return taking.length <= position && !taking.some((param) => nodeType(param.childForFieldName('pattern') ?? param) === 'rest_pattern');
}

/**
 * The one type `signature` names for its parameter at `position`, as an
 * annotation is read for any value (`declaredTypeIn`): not a type parameter,
 * a union, an intersection, an array or a promise. Whether a class can be
 * given as it is the type's own file's to say: an alias, an interface with a
 * construct signature, one with no member a class lacks (`name`) and
 * `Record<string, any>` all take a class (D209). A name written through a
 * namespace the file imports (`ns.T`, as vscode writes the one before its
 * `createInstance`) is the module's export of the last name.
 */
function namedTypeAt(signature: SyntaxNode, position: number): NamedType | null {
  const taking = takingOf(signature);
  const param = taking[position];
  if (param === undefined || taking.slice(0, position + 1).some((each) => nodeType(each.childForFieldName('pattern') ?? each) === 'rest_pattern')) return null;
  const annotation = findChildByType(param, 'type_annotation');
  const written = annotation === null ? undefined : typesIn(annotation)[0];
  const qualified = written !== undefined && nodeType(written) === 'generic_type' ? written.childForFieldName('name') : written;
  if (qualified != null && nodeType(qualified) === 'nested_type_identifier') {
    const namespace = qualified.childForFieldName('module');
    const name = qualified.childForFieldName('name');
    if (namespace === null || nodeType(namespace) !== 'identifier' || name === null) return null;
    let root = signature;
    while (root.parent !== null) root = root.parent;
    const module = namespaceImportModules(nodeNamedChildren(root)).get(namespace.text);
    return module === undefined ? null : { name: name.text, importModule: module };
  }
  // The name as it is written and nothing around it: `Omit<T, 'a'>` and
  // `Partial<T>` need less than `T` does, and `T & any` and `T | undefined`
  // take more than `T` (D211).
  const type = declaredTypeIn(annotation);
  return type === null || type.name === null || qualified == null || qualified.text !== type.name ? null : { name: type.name };
}

/** A type by the name the file writes, or by a module's export of it. */
interface NamedType {
  readonly name: string;
  readonly importModule?: string;
}

/** What a call says of what it returns, and the type that must take no class for it to be so. */
interface ArgumentOfSignatures {
  readonly argument: ReturnedArgument;
  readonly unlessGiven: NamedType | null;
}

/**
 * The argument that says what a call returns, for a function or method
 * declared by `seen`, the signatures a caller sees in the order written.
 * Declared one way, it is that declaration's. Declared several ways, it is
 * read only for the `InstanceType` form: every signature that has the form
 * takes the class at one position, and no other signature, before or after,
 * can be given a class there. One after is asked too, because the form may
 * refuse a call by what else it is given. A signature has no parameter
 * there, or, one of them at most, names one type for it (`unlessGiven`).
 */
function argumentOfSignatures(seen: readonly { readonly node: SyntaxNode; readonly argument: ReturnedArgument | null }[]): ArgumentOfSignatures | null {
  const [first] = seen;
  if (first === undefined) return null;
  if (seen.length === 1) return first.argument === null ? null : { argument: first.argument, unlessGiven: null };
  const argument = seen.find((each) => each.argument?.ofInstanceType === true)?.argument ?? null;
  if (argument === null) return null;
  const named: NamedType[] = [];
  for (const each of seen) {
    if (each.argument?.ofInstanceType === true) {
      if (each.argument.position !== argument.position) return null;
    } else if (!leavesAClassTo(each.node, argument.position)) {
      const name = namedTypeAt(each.node, argument.position);
      if (name === null) return null;
      named.push(name);
    }
  }
  return named.length > 1 ? null : { argument, unlessGiven: named[0] ?? null };
}

/**
 * `type` as a generic type that carries `parameter`: `G<…>` with the type
 * parameter as one whole type argument and written nowhere else in them
 * (`Ref<T>`, `Pair<string, T>`; not `Ref<T[]>`, not `Pair<T, T>`). Null for
 * any other type, and for a `G` that is not written as one named type.
 */
function carriedIn(type: SyntaxNode, parameter: string): CarriedType | null {
  if (nodeType(type) !== 'generic_type') return null;
  const typeArguments = type.childForFieldName('type_arguments');
  if (typeArguments === null) return null;
  let at: number | null = null;
  for (const [position, written] of typesIn(typeArguments).entries()) {
    if (nodeType(written) === 'type_identifier' && written.text === parameter) {
      if (at !== null) return null;
      at = position;
    } else if (namesTheType(written, parameter)) return null;
  }
  const name = instanceNameOf(type, false);
  return at === null || name === null || name.includes(UNION_SEPARATOR) ? null : { type: name, at };
}

/**
 * What a function returns when it returns a generic type of its own one type
 * parameter (`make<T>(…): Ref<T>`): a call that writes the type argument
 * (`make<X>(…)`) then gives a `Ref` that carries `X`. Null for any other
 * function. The parameters are not read: a written type argument is the type
 * whatever they say.
 */
function carriedReturnOf(fn: SyntaxNode): CarriedType | null {
  const returned = declaredReturnOf(fn);
  const typeParameters = findChildByType(fn, 'type_parameters');
  const [only, ...others] = typeParameters === null ? [] : typesIn(typeParameters);
  const parameter = only?.childForFieldName('name')?.text;
  return returned === null || parameter === undefined || others.length > 0 ? null : carriedIn(returned, parameter);
}

/** The type a function's return annotation writes, or null when it has none. */
function declaredReturnOf(fn: SyntaxNode): SyntaxNode | null {
  const annotation = fn.childForFieldName('return_type');
  return annotation === null || nodeType(annotation) !== 'type_annotation' ? null : typesIn(annotation)[0] ?? null;
}

/** Whether `name` is written as a type anywhere in `node`. */
function namesTheType(node: SyntaxNode, name: string): boolean {
  return (nodeType(node) === 'type_identifier' && node.text === name) || nodeNamedChildren(node).some((child) => namesTheType(child, name));
}

/** The node types of a method declared in a class or interface body with no body of its own. */
const METHOD_SIGNATURE_TYPES = new Set(['method_signature', 'abstract_method_signature']);

/**
 * A `TYPED_AS` record for each member of a class or interface body that says
 * the one type it is: a field or property by its annotation, or by `new X()`
 * when it has none; a constructor parameter property; a getter by its return
 * type; and a method by its return type, as what calling it gives. A type
 * inside `Promise<…>` is recorded as awaited, and `this` as the owner itself.
 * A member whose type is a union of two, an array or a type parameter has no
 * record, and a walk that reaches it stops (§10.3.1).
 *
 * A method declared more than once is read by its signatures, which are what
 * a caller sees, and has a record only when all of them say the same.
 */
function emitMemberTypes(ownerName: string, ownerLine: number, bodyNode: SyntaxNode, edges: EdgeRecord[]): void {
  const push = (name: SyntaxNode | null, type: DeclaredType | null, about: Omit<TypedMember, 'name' | 'awaited' | 'self'>): void => {
    if (name === null || !WRITTEN_MEMBER_NAMES.has(nodeType(name)) || type === null) return;
    // `this` is no type in a static member.
    if (type.name === null && about.isStatic) return;
    const member: TypedMember = { name: name.text, awaited: type.awaited, ...about, ...(type.name === null ? { self: true as const } : {}) };
    edges.push({ fromName: ownerName, fromLine: ownerLine, toName: type.name ?? ownerName, edgeType: TYPED_AS, member });
    for (const [at, later] of type.more.entries()) edges.push({ fromName: ownerName, fromLine: ownerLine, toName: later, edgeType: TYPED_AS, member: { ...member, part: at + 1 } });
  };
  let hasAMethodNobodyCanName = false;
  const methods = new Map<string, { readonly name: SyntaxNode; readonly isStatic: boolean; readonly isSignature: boolean; readonly type: DeclaredType | null; readonly argument: ReturnedArgument | null; readonly node: SyntaxNode }[]>();
  for (const member of nodeNamedChildren(bodyNode)) {
    const mt = nodeType(member);
    const isStatic = isStaticMember(member);
    const name = member.childForFieldName('name');
    if (mt === 'public_field_definition' || mt === 'property_signature') {
      const annotation = findChildByType(member, 'type_annotation');
      if (annotation !== null) push(name, declaredTypeIn(annotation), { isStatic, isCall: false });
      else {
        // `new ns.X()` names a class of another module, which a member type
        // stored by name cannot say, so it says nothing (R-24).
        const construction = constructionIn(member.childForFieldName('value'));
        const made = construction !== null && construction.qualifier === undefined ? construction.className : null;
        push(name, made === null ? null : { name: made, awaited: false, more: [] }, { isStatic, isCall: false, constructed: true });
      }
    } else if (mt === 'method_definition' && name?.text === 'constructor') {
      const params = member.childForFieldName('parameters');
      for (const param of params === null ? [] : nodeNamedChildren(params)) {
        if (!nodeChildren(param).some((child) => PARAMETER_PROPERTY_MARKS.has(nodeType(child)))) continue;
        push(findChildByType(param, 'identifier'), declaredTypeIn(findChildByType(param, 'type_annotation')), { isStatic: false, isCall: false });
      }
    } else if (mt === 'method_definition' && nodeChildren(member).some((child) => nodeType(child) === 'get')) {
      push(name, declaredTypeIn(member.childForFieldName('return_type')), { isStatic, isCall: false });
    } else if (name !== null && (METHOD_SIGNATURE_TYPES.has(mt) || (mt === 'method_definition' && !nodeChildren(member).some((child) => nodeType(child) === 'set')))) {
      // `a`, `'a'` and `['a']` are one method, and a computed name may be any.
      const spelled = fieldNameOf(name);
      if (spelled === null) continue;
      if (spelled === UNNAMED_MEMBERS) hasAMethodNobodyCanName = true;
      const key = `${String(isStatic)} ${spelled}`;
      const declared = methods.get(key) ?? [];
      declared.push({ name, isStatic, isSignature: METHOD_SIGNATURE_TYPES.has(mt), type: declaredTypeIn(member.childForFieldName('return_type')), argument: returnedArgumentOf(member), node: member });
      methods.set(key, declared);
    }
  }
  // What calling a method returns is said by every declaration of it. One in
  // another body of the owner's name, or under a name nobody can read, is not
  // among those compared below.
  if (hasAMethodNobodyCanName || !isDeclaredOnce(bodyNode, ownerName)) return;
  for (const declared of methods.values()) {
    const seen = declared.some((each) => each.isSignature) ? declared.filter((each) => each.isSignature) : declared;
    const [first] = seen;
    if (first === undefined) continue;
    // What a call is given says what it returns where there is one way to call
    // it, and for one form where there are several (`argumentOfSignatures`).
    const said = argumentOfSignatures(seen);
    if (said !== null && WRITTEN_MEMBER_NAMES.has(nodeType(first.name))) {
      edges.push(returnedByArgument(ownerName, ownerLine, { name: first.name.text, isStatic: first.isStatic, isCall: true, awaited: false }, said));
      continue;
    }
    if (first.type === null) continue;
    const { type } = first;
    if (seen.every((each) => each.type !== null && each.type.name === type.name && each.type.awaited === type.awaited && each.type.more.join(UNION_SEPARATOR) === type.more.join(UNION_SEPARATOR))) {
      push(seen.find((each) => WRITTEN_MEMBER_NAMES.has(nodeType(each.name)))?.name ?? null, type, { isStatic: first.isStatic, isCall: true });
    }
  }
}

/**
 * A `TYPED_AS` record for each top-level function that says the one type
 * calling it gives: a declaration by its return type, and a constant set to a
 * function by that function's. A function declared more than once is read by
 * its signatures, as a method is (`emitMemberTypes`). The constants a file
 * exports that are no function get theirs from `emitExportedNames`.
 */
function emitReturnTypes(topLevel: readonly SyntaxNode[], edges: EdgeRecord[]): void {
  const functions = new Map<string, { readonly line: number; readonly isSignature: boolean; readonly type: DeclaredType | null; readonly argument: ReturnedArgument | null; readonly carried: CarriedType | null; readonly node: SyntaxNode }[]>();
  for (const node of topLevel) {
    const declNode = topLevelDeclaration(node);
    if (declNode === null) continue;
    const t = nodeType(declNode);
    let name: string | null = null;
    let written: SyntaxNode | null = null;
    if (t === 'function_declaration' || t === 'generator_function_declaration' || t === 'function_signature') {
      name = declNode.childForFieldName('name')?.text ?? null;
      written = declNode;
    } else if (t === 'lexical_declaration' || t === 'variable_declaration') {
      const declarator = findChildByType(declNode, 'variable_declarator');
      const value = declarator?.childForFieldName('value') ?? null;
      // An annotation on the constant is what a caller sees, and is not read.
      if (declarator != null && isFunctionValue(value) && findChildByType(declarator, 'type_annotation') === null) {
        name = declarator.childForFieldName('name')?.text ?? null;
        written = value;
      }
    }
    if (name === null || written === null) continue;
    const declared = functions.get(name) ?? [];
    // An overload beside a body is a signature; `declare function` is the function itself.
    declared.push({ line: nodeStartLine(declNode), isSignature: t === 'function_signature' && !isAmbientFunction(declNode), type: declaredTypeIn(written.childForFieldName('return_type')), argument: returnedArgumentOf(written), carried: carriedReturnOf(written), node: written });
    functions.set(name, declared);
  }
  for (const [name, declared] of functions) {
    const seen = declared.some((each) => each.isSignature) ? declared.filter((each) => each.isSignature) : declared;
    const type = seen[0]?.type ?? null;
    const row = declared.find((each) => !each.isSignature);
    const said = argumentOfSignatures(seen);
    if (said !== null && row !== undefined) {
      edges.push(returnedByArgument(name, row.line, { name: RETURNED, isStatic: false, isCall: true, awaited: false }, said));
      continue;
    }
    if (type === null || type.name === null || row === undefined) continue;
    if (!seen.every((each) => each.type !== null && each.type.name === type.name && each.type.awaited === type.awaited)) continue;
    // As for an argument: one way to call it, and the type it returns itself, not a promise of it.
    const carried = seen.length === 1 && !type.awaited ? seen[0]?.carried ?? null : null;
    const member: TypedMember = { name: RETURNED, isStatic: false, isCall: true, awaited: type.awaited, ...(carried !== null ? { typeArgument: carried.at } : {}) };
    edges.push({ fromName: name, fromLine: row.line, toName: type.name, edgeType: TYPED_AS, member });
  }
}

/** The `TYPED_AS` record of a member whose call returns what one argument says. */
function returnedByArgument(ownerName: string, ownerLine: number, member: TypedMember, said: ArgumentOfSignatures): EdgeRecord {
  const { position, carried, itself } = said.argument;
  if (said.unlessGiven !== null) {
    const { name, importModule } = said.unlessGiven;
    return { fromName: ownerName, fromLine: ownerLine, toName: name, ...(importModule === undefined ? {} : { importModule }), edgeType: TYPED_AS, member: { ...member, argument: position, unlessGiven: true } };
  }
  if (itself) return { fromName: ownerName, fromLine: ownerLine, toName: ownerName, edgeType: TYPED_AS, member: { ...member, argument: position, self: true } };
  if (carried === null) return { fromName: ownerName, fromLine: ownerLine, toName: ownerName, edgeType: TYPED_AS, member: { ...member, argument: position } };
  return { fromName: ownerName, fromLine: ownerLine, toName: carried.type, edgeType: TYPED_AS, member: { ...member, argument: position, typeArgument: carried.at } };
}

/**
 * A `TYPED_AS` record for each constant at the top level set to a call of a
 * function by its bare name with one type argument written
 * (`const ref = make<X>(…)`), `X` being one named type. Whether the function
 * returns a type that carries `X` is the function's file's to say, and is
 * read when a call is given the constant. A constant with an annotation is
 * what the annotation says and is not read.
 */
function emitMadeConstants(topLevel: readonly SyntaxNode[], edges: EdgeRecord[]): void {
  for (const node of topLevel) {
    const declNode = topLevelDeclaration(node);
    if (declNode === null || nodeType(declNode) !== 'lexical_declaration' || !nodeChildren(declNode).some((each) => nodeType(each) === 'const')) continue;
    for (const declarator of nodeNamedChildren(declNode)) {
      if (nodeType(declarator) !== 'variable_declarator' || findChildByType(declarator, 'type_annotation') !== null) continue;
      const name = declarator.childForFieldName('name');
      const value = declarator.childForFieldName('value');
      if (name === null || nodeType(name) !== 'identifier' || value === null || nodeType(value) !== 'call_expression') continue;
      const maker = value.childForFieldName('function');
      const typeArguments = value.childForFieldName('type_arguments');
      const [only, ...others] = typeArguments === null ? [] : typesIn(typeArguments);
      const type = others.length > 0 ? null : instanceNameOf(only, false);
      if (maker === null || nodeType(maker) !== 'identifier' || type === null || type.includes(UNION_SEPARATOR)) continue;
      const member: TypedMember = { name: name.text, isStatic: false, isCall: false, awaited: false, madeBy: { name: maker.text, isExported: nodeType(node) === 'export_statement' } };
      edges.push({ fromName: name.text, fromLine: nodeStartLine(declNode), toName: type, edgeType: TYPED_AS, member });
    }
  }
}

/** The `const` declarators at the top level of a file whose name is one identifier, each with whether its statement exports it. */
function topLevelConstants(topLevel: readonly SyntaxNode[]): { readonly declarator: SyntaxNode; readonly name: string; readonly line: number; readonly isExported: boolean }[] {
  const found: { declarator: SyntaxNode; name: string; line: number; isExported: boolean }[] = [];
  for (const node of topLevel) {
    const declNode = topLevelDeclaration(node);
    if (declNode === null || nodeType(declNode) !== 'lexical_declaration' || !nodeChildren(declNode).some((each) => nodeType(each) === 'const')) continue;
    for (const declarator of nodeNamedChildren(declNode)) {
      const name = nodeType(declarator) === 'variable_declarator' ? declarator.childForFieldName('name') : null;
      if (name === null || nodeType(name) !== 'identifier') continue;
      found.push({ declarator, name: name.text, line: nodeStartLine(declNode), isExported: nodeType(node) === 'export_statement' });
    }
  }
  return found;
}

/** `X.m` written with no `?.`, as the text of `X` and the name `m`. */
function plainMemberOf(node: SyntaxNode | null): { readonly object: string; readonly member: string } | null {
  if (node === null || nodeType(node) !== 'member_expression' || findChildByType(node, 'optional_chain') !== null) return null;
  const object = node.childForFieldName('object');
  const property = node.childForFieldName('property');
  if (object === null || property === null || nodeType(property) !== 'property_identifier') return null;
  return { object: object.text, member: property.text };
}

/**
 * A `TYPED_AS` record for each constant at the top level set to a method
 * bound to the value it was read from (`const run = tool.run.bind(tool)`),
 * where `tool` is a constant at the top level of the same file that says the
 * one type it is, as an exported constant does: by its annotation, or by
 * `new X()` when it has none. Calling the constant calls that method.
 *
 * Bound with a further argument, the constant is another function, and bound
 * to another value it is not known to be called as written. A constant with
 * an annotation is what the annotation says. None of those is read.
 */
function emitBoundConstants(topLevel: readonly SyntaxNode[], edges: EdgeRecord[]): void {
  const constants = topLevelConstants(topLevel);
  for (const { declarator, name, line, isExported } of constants) {
    const value = declarator.childForFieldName('value');
    if (value === null || nodeType(value) !== 'call_expression' || findChildByType(declarator, 'type_annotation') !== null) continue;
    if (value.childForFieldName('type_arguments') !== null) continue;
    const binder = value.childForFieldName('function');
    if (binder === null || nodeType(binder) !== 'member_expression' || findChildByType(binder, 'optional_chain') !== null) continue;
    const property = binder.childForFieldName('property');
    if (property === null || nodeType(property) !== 'property_identifier' || property.text !== 'bind') continue;
    const method = plainMemberOf(binder.childForFieldName('object'));
    const given = value.childForFieldName('arguments');
    const [only, ...others] = given === null ? [] : nodeNamedChildren(given);
    if (method === null || only === undefined || others.length > 0 || nodeType(only) !== 'identifier' || only.text !== method.object) continue;
    const receiver = constants.find((each) => each.name === method.object);
    if (receiver === undefined) continue;
    const annotation = findChildByType(receiver.declarator, 'type_annotation');
    const type = annotation !== null ? declaredTypeIn(annotation) : null;
    const [written] = annotation === null ? [] : typesIn(annotation);
    const made = annotation === null ? (constructionIn(receiver.declarator.childForFieldName('value'))?.className ?? null) : null;
    // One named type: an intersection is several, the later ones perhaps with
    // no name (`X & { m(): void }`), and a promise is not what the value is.
    const isSeveral = written !== undefined && intersectionPartsOf(written).length > 1;
    const typeName = type !== null ? (type.awaited || isSeveral ? null : type.name) : made;
    if (typeName === null) continue;
    const member: TypedMember = { name, isStatic: false, isCall: false, awaited: false, ...(made !== null ? { constructed: true as const } : {}), boundTo: { member: method.member, isExported } };
    edges.push({ fromName: name, fromLine: line, toName: typeName, edgeType: TYPED_AS, member });
  }
}

/**
 * A `TYPED_AS` record for each name the file exports that gets no row: a
 * constant, a variable, a namespace, a local exported in a list. One that is
 * a `const` and says the one type it is, by its annotation or by `new X()`
 * when it has none, names that type; any other names `UNTYPED`.
 *
 * The second kind is recorded because an `export *` in the same file does
 * not supply a name the file exports itself. With no record the name looked
 * like one the file does not have, and what a file behind the star exports
 * under it was taken for it (D189). A constant set to a function is that
 * function, which has a row, and a name exported from another file
 * (`export { x } from`) has a marker row.
 */
function emitExportedNames(topLevel: readonly SyntaxNode[], edges: EdgeRecord[], isJavaScript: boolean): void {
  for (const node of topLevel) {
    if (nodeType(node) !== 'export_statement') continue;
    const line = nodeStartLine(node);
    const push = (name: string | undefined, typeName: string = UNTYPED, constructed = false): void => {
      if (name === undefined) return;
      const member: TypedMember = { name, isStatic: false, isCall: false, awaited: false, constant: true, ...(constructed ? { constructed: true as const } : {}) };
      edges.push({ fromName: name, fromLine: line, toName: typeName, edgeType: TYPED_AS, member });
    };
    for (const child of nodeNamedChildren(node)) {
      const declNode = nodeType(child) === 'ambient_declaration' ? (nodeNamedChildren(child)[0] ?? child) : child;
      const t = nodeType(declNode);
      if (t === 'namespace_export') {
        push(findChildByType(declNode, 'identifier')?.text);
      } else if (t === 'export_clause' && node.childForFieldName('source') === null) {
        for (const specifier of nodeNamedChildren(declNode)) push((specifier.childForFieldName('alias') ?? specifier.childForFieldName('name'))?.text);
      } else if (t === 'internal_module' || t === 'module' || t === 'import_alias') {
        // `namespace a.b {}` exports `a`.
        const name = declNode.childForFieldName('name') ?? findChildByType(declNode, 'identifier');
        if (name !== null && nodeType(name) !== 'string') push(name.text.split('.', 1)[0]);
      } else if (t === 'lexical_declaration' || t === 'variable_declaration') {
        const isConst = nodeChildren(declNode).some((each) => nodeType(each) === 'const');
        for (const declarator of nodeNamedChildren(declNode)) {
          const name = nodeType(declarator) === 'variable_declarator' ? declarator.childForFieldName('name') : null;
          if (name === null) continue;
          if (nodeType(name) !== 'identifier') {
            for (const bound of namesBoundBy(name)) push(bound);
            continue;
          }
          const value = declarator.childForFieldName('value');
          if (isFunctionValue(value)) continue;
          // A JavaScript constant says its type in a comment, which is not read here.
          if (!isConst || isJavaScript) {
            push(name.text);
            continue;
          }
          const annotation = findChildByType(declarator, 'type_annotation');
          const type = annotation !== null ? declaredTypeIn(annotation) : null;
          const made = annotation === null ? (constructionIn(value)?.className ?? null) : null;
          // What a promise gives is not what the constant is, and `this` is no type here.
          const typeName = type !== null && !type.awaited ? type.name : made;
          push(name.text, typeName ?? UNTYPED, typeName !== null && made !== null);
        }
      }
    }
  }
}

const AUGMENTABLE_DECLARATION_TYPES: ReadonlySet<string> = new Set([
  'class_declaration',
  'abstract_class_declaration',
  'interface_declaration',
  'function_signature',
  'function_declaration',
]);

/**
 * A `TYPED_AS` record for each class, interface or function a
 * `declare module '<specifier>' { … }` block declares. The block adds members
 * to a class or an interface of the module it names, and overloads to a
 * function of it, and the module's own file lists none of them: a walk that
 * reads the file alone commits to a reading the compiler does not make
 * (D186, D192). The specifier is placed by `extractFile`, which has the
 * resolver; this only says which names the block declares.
 */
function emitModuleAugmentations(topLevel: readonly SyntaxNode[], edges: EdgeRecord[]): void {
  for (const node of topLevel) {
    if (nodeType(node) !== 'ambient_declaration') continue;
    const block = nodeNamedChildren(node)[0];
    if (block === undefined || nodeType(block) !== 'module') continue;
    const specifier = block.childForFieldName('name');
    const body = block.childForFieldName('body');
    if (specifier === null || nodeType(specifier) !== 'string' || body === null) continue;
    const module = specifier.text.slice(1, -1);
    for (const child of nodeNamedChildren(body)) {
      const declared = nodeType(child) === 'export_statement' ? (nodeNamedChildren(child).find((each) => AUGMENTABLE_DECLARATION_TYPES.has(nodeType(each))) ?? child) : child;
      if (!AUGMENTABLE_DECLARATION_TYPES.has(nodeType(declared))) continue;
      const name = declared.childForFieldName('name')?.text;
      if (name === undefined) continue;
      const member: TypedMember = { name, isStatic: false, isCall: false, awaited: false, augments: true };
      edges.push({ fromName: name, fromLine: nodeStartLine(declared), toName: module, edgeType: TYPED_AS, member });
    }
  }
}

/**
 * Extract all identifier tokens from chunk content for `identifier_fts`.
 * Returns a whitespace-separated, deduplicated list of identifier strings.
 * The unicode61 tokeniser takes `$` for a separator, so `a$` is found as `a`.
 */
export function extractIdentifiers(content: string): string {
  return [...new Set(identifiersIn(content))].join(' ');
}

/**
 * Append qualified compound strings (e.g. "Class.method", F5) to an
 * already-built identifier bag, deduplicated and appended AFTER the bare
 * bag — never interleaved — so the qualified compound's own two sub-tokens
 * (post unicode61 tokenisation, which splits on '.') land adjacent to each
 * other and are not accidentally split apart by an unrelated bare token.
 */
function appendQualifiedCompounds(base: string, extra: readonly string[]): string {
  if (extra.length === 0) return base;
  const seen = new Set(base.length > 0 ? base.split(' ') : []);
  for (const q of extra) seen.add(q);
  return [...seen].join(' ');
}

// ---------------------------------------------------------------------------
// Private hash helpers for symbol records
// ---------------------------------------------------------------------------

function chunkTypeToKind(t: ChunkType): string {
  switch (t) {
    case 'function': return 'function';
    case 'class_shell': return 'class';
    case 'method': return 'method';
    case 'interface': return 'interface';
    case 'type': return 'type';
    default: return 'const';
  }
}
