// The TypeScript compiler behind `mast index --checker` (ADR 025).
//
// TypeScript 7 is a native program, one per platform, that answers over a pipe.
// This module is the only one that imports it, and only the checker pass
// imports this module, so an index made without `--checker` neither needs the
// program nor waits for it to load.

import { resolve, sep, dirname } from 'node:path';
import fg from 'fast-glob';
import { API, SymbolFlags, type Checker, type Program, type Snapshot } from 'typescript-native/sync';
import {
  getLeadingCommentRanges,
  isAsExpression,
  isBinaryExpression,
  isBindingElement,
  isCallExpression,
  isClassDeclaration,
  isClassExpression,
  isConstructorDeclaration,
  isDecorator,
  isGetAccessorDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isJsxAttribute,
  isMethodDeclaration,
  isNewExpression,
  isNonNullExpression,
  isParameterDeclaration,
  isParenthesizedExpression,
  isPartOfTypeNode,
  isPropertyAccessExpression,
  isSatisfiesExpression,
  isSetAccessorDeclaration,
  isShorthandPropertyAssignment,
  isTaggedTemplateExpression,
  isTypeAssertion,
  isVariableDeclaration,
  SyntaxKind,
  type Identifier,
  type Node,
  type SourceFile,
} from 'typescript-native/ast';
import { UserError } from '../user-error.js';
import {
  relPath,
  type CallSiteClassification,
  type ClassifyInput,
  type ResolvedCall,
  type TsProjectDescriptor,
  type TsProjectDiscoveryResult,
  type TsProjectHandle,
  type TsProjectResolver,
  type TsProjectSkip,
} from './checker-resolver.js';

/**
 * tsconfig.json locations that are structurally never real, standalone
 * projects — excluded before even attempting to parse them so a large
 * `node_modules` tree costs nothing.
 */
const DISCOVERY_IGNORE = ['**/node_modules/**', '**/dist/**', '**/.build/**', '**/coverage/**'];

/** The compiler could not be started: most often there is no build of it for this platform. */
export class CompilerUnavailableError extends UserError {
  constructor(cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `--checker needs the TypeScript compiler, which could not be started: ${reason} ` +
      'Reinstall mast without leaving out optional dependencies, or run `mast index` without --checker.',
    );
    this.name = 'CompilerUnavailableError';
  }
}

/** One place a file uses a name as a value. */
interface NameUse {
  readonly node: Identifier;
  readonly line: number;
  /** The line that says which declaration the use is in: a decorator above a class is the class's, whose own lines start below it. */
  readonly ownerLine: number;
  readonly isCall: boolean;
}

/** Where a call's name is declared. */
interface Declaration {
  readonly filePath: string;
  /** From its first line, decorators included, to the line of its name. mast's row for it is on one of them. */
  readonly firstLine: number;
  readonly nameLine: number;
  /** What it is declared in: the same for the overloads of a function and for the parts of an interface. */
  readonly owner: string;
}

function lineAt(sourceFile: SourceFile, position: number): number {
  return sourceFile.getLineAndCharacterOfPosition(position).line + 1;
}

/**
 * True when `node` names what a call, a `new` or a tagged template calls,
 * direct, via `.property(...)`, or inside what does not change the callee:
 * `f!()`, `(f as T)()`, `(0, f)()`.
 */
function isCallShaped(node: Identifier): boolean {
  const parent = node.parent;
  let callee: Node = isPropertyAccessExpression(parent) && parent.name === node ? parent : node;
  while (isSameValueAs(callee.parent, callee)) callee = callee.parent;
  const call = callee.parent;
  return ((isCallExpression(call) || isNewExpression(call)) && call.expression === callee) ||
    (isTaggedTemplateExpression(call) && call.tag === callee);
}

/** True when the value of `outer` is that of `inner`, written inside it. */
function isSameValueAs(outer: Node, inner: Node): boolean {
  return isParenthesizedExpression(outer) || isNonNullExpression(outer) || isAsExpression(outer) || isSatisfiesExpression(outer) ||
    isTypeAssertion(outer) || (isBinaryExpression(outer) && outer.operatorToken.kind === SyntaxKind.CommaToken && outer.right === inner);
}

/**
 * True when `node` stands for a value declared elsewhere: not in a type, and
 * not the name of what is declared there. `{ f }` and `const { f } = module`
 * do both, and are uses.
 */
function isValueUse(node: Identifier): boolean {
  const { parent } = node;
  if (isPartOfTypeNode(node)) return false;
  if (isPropertyAccessExpression(parent) || isShorthandPropertyAssignment(parent) || isBindingElement(parent)) return true;
  return !isJsxAttribute(parent) && !('name' in parent && parent.name === node);
}

/**
 * The line of the member a decorator around `node` is on, when the member can
 * have a symbol of its own: a method, an accessor, a constructor, or one of
 * their parameters. Undefined for a decorator on a class or a field, whose
 * call is the class's, and outside a decorator.
 */
function decoratedMemberLine(node: Node, sourceFile: SourceFile): number | undefined {
  const on = decoratedBy(node);
  if (on === undefined || (!isMethodDeclaration(on) && !isGetAccessorDeclaration(on) && !isSetAccessorDeclaration(on) && !isConstructorDeclaration(on))) {
    return undefined;
  }
  return lineAfterDecorators(on, sourceFile);
}

/** What the decorator around `node` is on: for one on a parameter, what has the parameter. Undefined outside a decorator. */
function decoratedBy(node: Node): Node | undefined {
  // A source file's `parent` is undefined, whatever its type says.
  let decorator: Node | undefined = node;
  while (decorator !== undefined && !isDecorator(decorator)) decorator = decorator.parent;
  if (decorator === undefined) return undefined;
  return isParameterDeclaration(decorator.parent) ? decorator.parent.parent : decorator.parent;
}

/** Where a declaration starts for mast: after its own decorators and any comment between. */
function lineAfterDecorators(on: Node, sourceFile: SourceFile): number {
  const modifiers = 'modifiers' in on ? (on as { readonly modifiers?: readonly Node[] }).modifiers ?? [] : [];
  const last = modifiers.filter(isDecorator).at(-1);
  if (last === undefined) return lineAt(sourceFile, on.getStart(sourceFile));
  const text = sourceFile.text;
  let start = (getLeadingCommentRanges(text, last.end) ?? []).at(-1)?.end ?? last.end;
  while (start < text.length && /\s/.test(text.charAt(start))) start++;
  return lineAt(sourceFile, start);
}

/**
 * The names a file uses as values, each with its uses in source order.
 *
 * Read once for a file and not once for a candidate: the pass asks about one
 * file as many times as it has candidates in it.
 */
function usesByName(sourceFile: SourceFile): Map<string, NameUse[]> {
  const uses = new Map<string, NameUse[]>();
  const visit = (node: Node): void => {
    if (isIdentifier(node) && isValueUse(node)) {
      const named = uses.get(node.text) ?? [];
      const line = lineAt(sourceFile, node.getStart(sourceFile));
      const on = decoratedBy(node);
      const isOnClass = on !== undefined && (isClassDeclaration(on) || isClassExpression(on));
      named.push({ node, line, ownerLine: isOnClass ? lineAfterDecorators(on, sourceFile) : line, isCall: isCallShaped(node) });
      uses.set(node.text, named);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  for (const named of uses.values()) named.sort((a, b) => a.node.getStart(sourceFile) - b.node.getStart(sourceFile));
  return uses;
}

/** What is kept of one file for as long as its project is loaded. */
interface FileUses {
  readonly sourceFile: SourceFile;
  readonly lines: readonly string[];
  readonly uses: ReadonlyMap<string, readonly NameUse[]>;
}

class NativeProjectHandle implements TsProjectHandle {
  private loaded: { readonly snapshot: Snapshot; readonly program: Program; readonly checker: Checker } | null;
  private readonly files = new Map<string, FileUses | null>();
  private readonly declarations = new Map<Identifier, readonly Declaration[]>();

  constructor(api: API, descriptor: TsProjectDescriptor, private readonly projectRoot: string) {
    const snapshot = api.createSnapshot({
      createPrograms: [{ rootFiles: descriptor.fileNames, compilerOptions: { ...descriptor.compilerOptions, noEmit: true } }],
    });
    const [program] = snapshot.operation.createdPrograms;
    const project = snapshot.getProject(program.id);
    if (project === undefined) throw new Error(`The compiler made no project for ${descriptor.configDir}`);
    this.loaded = { snapshot, program, checker: project.checker };
  }

  classify(input: ClassifyInput): CallSiteClassification {
    if (this.loaded === null) throw new Error('NativeProjectHandle.classify() called after dispose()');
    const file = this.usesOf(this.loaded.program, input.relFilePath);
    // Defensive only: the orchestrator only routes candidates whose file was
    // discovered as a member of THIS project's fileNames.
    if (file === null) return { kind: 'unresolved' };

    // A chunk's stored text runs `context_lines` (MAST_SPEC §6.1) past its
    // declaration, so the name can be matched from a line outside these. That
    // line belongs to a neighbouring declaration, which is a candidate of its
    // own. The window was once padded by five lines to reach it, and the edge
    // was then written from this chunk's symbol: 2,637 of 5,591 checker edges on
    // n8n named a caller that does not contain the call (D154).
    const uses = (file.uses.get(input.bareName) ?? []).filter((use) => use.ownerLine >= input.startLine && use.ownerLine <= input.endLine);
    if (uses.length === 0) return { kind: 'non_call_site' };

    // All of them, and not the first alone: one call of something else says
    // nothing of the next (D370).
    const { checker } = this.loaded;
    const judged = uses.map((use) => ({ use, stands: this.standsFor(checker, use, input) }));
    const calls = judged.flatMap(({ use, stands }) => (use.isCall && stands === 'queried' ? [this.resolvedCall(file, use)] : []));
    const [first, ...others] = calls;
    if (first !== undefined) return { kind: 'resolves_to_queried', calls: [first, ...others] };
    // A use that is not a call, as `map(f)` or `<View />`, is no caller, and is
    // one more place a rename has to change. It stays listed to review (D371).
    return { kind: judged.every(({ stands }) => stands === 'different') ? 'resolves_to_different' : 'unresolved' };
  }

  private standsFor(checker: Checker, use: NameUse, input: ClassifyInput): 'queried' | 'different' | 'unknown' {
    const declarations = this.declarationsOf(checker, use.node);
    if (declarations.length === 0) return 'unknown';
    const isQueried = (d: Declaration): boolean =>
      d.filePath === input.queriedFilePath && d.firstLine <= input.queriedLine && input.queriedLine <= d.nameLine;
    if (!declarations.some(isQueried)) return 'different';
    // On a value of type `A | B` the name is declared in both. The call may
    // reach the one asked about, so it is neither verified nor dismissed: it
    // stays listed to review, as the resolver's own one-of-several calls are.
    return new Set(declarations.map((d) => d.owner)).size > 1 ? 'unknown' : 'queried';
  }

  private resolvedCall({ sourceFile, lines }: FileUses, { node, line }: NameUse): ResolvedCall {
    const memberLine = decoratedMemberLine(node, sourceFile);
    return {
      callLine: line,
      context: (lines[line - 1] ?? '').trim(),
      ...(memberLine === undefined ? {} : { decoratedMemberLine: memberLine }),
    };
  }

  dispose(): void {
    // The compiler keeps a project's program for as long as a snapshot holds
    // it. Every program held at once took 2.45 GB on 762 files.
    this.loaded?.snapshot.dispose();
    this.loaded = null;
    this.files.clear();
    this.declarations.clear();
  }

  private usesOf(program: Program, relFilePath: string): FileUses | null {
    const known = this.files.get(relFilePath);
    if (known !== undefined) return known;
    const sourceFile = program.getSourceFile(resolve(this.projectRoot, relFilePath).split(sep).join('/'));
    const file = sourceFile === undefined ? null : { sourceFile, lines: sourceFile.text.split('\n'), uses: usesByName(sourceFile) };
    this.files.set(relFilePath, file);
    return file;
  }

  /** Every place what `name` stands for is declared, behind every import and re-export of it. */
  private declarationsOf(checker: Checker, name: Identifier): readonly Declaration[] {
    const known = this.declarations.get(name);
    if (known !== undefined) return known;
    // `const { f } = module` names a new constant. What it takes is not asked
    // for, so the use is of an unknown declaration.
    if (isBindingElement(name.parent)) return [];
    // In `{ f }` the name is the new property's as well as the value's.
    const symbol = isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
    // Without following the alias, an imported name's symbol is the import
    // itself, and 2% of definite calls resolved instead of 38%.
    const target = symbol !== undefined && (symbol.flags & SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
    const declarations = (target?.declarations ?? []).flatMap((handle) => {
      const node = handle.resolve();
      return node === undefined ? [] : [this.declarationAt(node)];
    });
    this.declarations.set(name, declarations);
    return declarations;
  }

  private declarationAt(node: Node): Declaration {
    const sourceFile = node.getSourceFile();
    // A handle has a path of its own, but in the form the compiler compares
    // paths in, which is lower case where the file system ignores case.
    const filePath = relPath(resolve(sourceFile.fileName), this.projectRoot);
    // What `import * as f` names is a whole file, which has no parent, whatever its type says.
    const parent: Node | undefined = node.parent;
    if (parent === undefined) return { filePath, firstLine: 1, nameLine: 1, owner: filePath };
    const name = 'name' in node ? (node as { readonly name?: Node }).name : undefined;
    // A constant's row is on the line of its `const`.
    const start = isVariableDeclaration(node) ? node.parent.parent : node;
    const named = (isClassDeclaration(parent) || isClassExpression(parent) || isInterfaceDeclaration(parent)) && parent.name !== undefined;
    return {
      filePath,
      firstLine: lineAt(sourceFile, start.getStart(sourceFile)),
      nameLine: lineAt(sourceFile, (name ?? node).getStart(sourceFile)),
      owner: named ? `${filePath}:${parent.name.text}` : `${filePath}@${parent.pos}`,
    };
  }
}

/** The projects of one directory, read and checked by one compiler process. */
export class NativeTsProjects implements TsProjectResolver {
  private api: API | null = null;

  constructor(private readonly projectRoot: string) {}

  /**
   * Enumerate every tsconfig project under the project root.
   *
   * A tsconfig.json is a real, checkable project when the compiler resolves at
   * least one source file for it. A base config meant to be `extends`-ed (e.g.
   * `tsconfig.base.json`) declares no "include"/"files" of its own and resolves
   * zero files — skipped with reason `no_include_base_config`. A config that
   * fails to parse is skipped with the parser's own error text.
   */
  discoverProjects(): TsProjectDiscoveryResult {
    const configPaths = fg
      .sync('**/tsconfig.json', {
        cwd: this.projectRoot,
        ignore: DISCOVERY_IGNORE,
        absolute: true,
        onlyFiles: true,
        followSymbolicLinks: false,
      })
      .sort();

    const projects: TsProjectDescriptor[] = [];
    const skipped: TsProjectSkip[] = [];
    for (const configPath of configPaths) {
      const configDir = relPath(dirname(configPath), this.projectRoot);
      const { config, error } = this.compiler().readConfigFile(configPath);
      if (error !== undefined) {
        skipped.push({ configDir, reason: `tsconfig_parse_error: ${error.text}` });
        continue;
      }
      // Named by its file: the default `typeRoots` (every `node_modules/@types`
      // above a directory) are found from there. Without it they came from the
      // directory mast was launched in (D221, the class of D203).
      const parsed = this.compiler().parseJsonConfigFileContent(config, { configFileName: configPath });
      if (parsed.fileNames.length === 0) {
        skipped.push({ configDir, reason: 'no_include_base_config' });
        continue;
      }
      // Since TypeScript 6 a config that lists no `types` gets none, where it
      // got every `@types` package before. A project written for the earlier
      // default uses those globals, and calls of them would be unresolved.
      projects.push({ configDir, fileNames: parsed.fileNames, compilerOptions: { types: ['*'], ...parsed.options } });
    }
    return { projects, skipped };
  }

  loadProgram(descriptor: TsProjectDescriptor): TsProjectHandle {
    return new NativeProjectHandle(this.compiler(), descriptor, this.projectRoot);
  }

  close(): void {
    this.api?.close();
    this.api = null;
  }

  private compiler(): API {
    if (this.api !== null) return this.api;
    try {
      // The constructor finds the program and starts it; the read is the first
      // answer from it, and any would do.
      const api = new API({ cwd: this.projectRoot });
      api.readConfigFile(resolve(this.projectRoot, 'tsconfig.json'));
      this.api = api;
      return api;
    } catch (err) {
      throw new CompilerUnavailableError(err);
    }
  }
}
