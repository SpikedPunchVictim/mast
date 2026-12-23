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
  isCallExpression,
  isClassDeclaration,
  isClassExpression,
  isConstructorDeclaration,
  isDecorator,
  isGetAccessorDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isMethodDeclaration,
  isNewExpression,
  isParameterDeclaration,
  isPropertyAccessExpression,
  isSetAccessorDeclaration,
  type Identifier,
  type Node,
  type SourceFile,
} from 'typescript-native/ast';
import { UserError } from '../user-error.js';
import {
  relPath,
  type CallSiteClassification,
  type ClassifyInput,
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

interface IdentifierOccurrence {
  readonly node: Identifier;
  readonly line: number;
}

/** Where a call's name is declared. */
interface Declaration {
  readonly filePath: string;
  readonly line: number;
  /** What it is declared in: the same for the overloads of a function and for the parts of an interface. */
  readonly owner: string;
}

function lineAt(sourceFile: SourceFile, position: number): number {
  return sourceFile.getLineAndCharacterOfPosition(position).line + 1;
}

/** True when `node` is the callee of a CallExpression/NewExpression, direct or via `.property(...)`. */
function isCallShaped(node: Identifier): boolean {
  const parent = node.parent;
  const callee: Node = isPropertyAccessExpression(parent) && parent.name === node ? parent : node;
  const call = callee.parent;
  return (isCallExpression(call) || isNewExpression(call)) && call.expression === callee;
}

/**
 * The line of the member a decorator around `node` is on, when the member can
 * have a symbol of its own: a method, an accessor, a constructor, or one of
 * their parameters. Undefined for a decorator on a class or a field, whose
 * call is the class's, and outside a decorator.
 */
function decoratedMemberLine(node: Node, sourceFile: SourceFile): number | undefined {
  // A source file's `parent` is undefined, whatever its type says.
  let decorator: Node | undefined = node;
  while (decorator !== undefined && !isDecorator(decorator)) decorator = decorator.parent;
  if (decorator === undefined) return undefined;
  const on: Node = isParameterDeclaration(decorator.parent) ? decorator.parent.parent : decorator.parent;
  if (!isMethodDeclaration(on) && !isGetAccessorDeclaration(on) && !isSetAccessorDeclaration(on) && !isConstructorDeclaration(on)) {
    return undefined;
  }
  // Where the member starts for mast: after its own decorators and any
  // comment between. A constructor can have none.
  const last = (on.modifiers ?? []).filter(isDecorator).at(-1);
  if (last === undefined) return lineAt(sourceFile, on.getStart(sourceFile));
  const text = sourceFile.text;
  let start = (getLeadingCommentRanges(text, last.end) ?? []).at(-1)?.end ?? last.end;
  while (start < text.length && /\s/.test(text.charAt(start))) start++;
  return lineAt(sourceFile, start);
}

/**
 * The names a file calls, each with its calls in source order.
 *
 * Read once for a file and not once for a candidate: the pass asks about one
 * file as many times as it has candidates in it.
 */
function callsByName(sourceFile: SourceFile): Map<string, IdentifierOccurrence[]> {
  const calls = new Map<string, IdentifierOccurrence[]>();
  const visit = (node: Node): void => {
    if (isIdentifier(node) && isCallShaped(node)) {
      const named = calls.get(node.text) ?? [];
      named.push({ node, line: lineAt(sourceFile, node.getStart(sourceFile)) });
      calls.set(node.text, named);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  for (const named of calls.values()) named.sort((a, b) => a.node.getStart(sourceFile) - b.node.getStart(sourceFile));
  return calls;
}

/** What is kept of one file for as long as its project is loaded. */
interface FileCalls {
  readonly sourceFile: SourceFile;
  readonly lines: readonly string[];
  readonly calls: ReadonlyMap<string, readonly IdentifierOccurrence[]>;
}

class NativeProjectHandle implements TsProjectHandle {
  private loaded: { readonly snapshot: Snapshot; readonly program: Program; readonly checker: Checker } | null;
  private readonly files = new Map<string, FileCalls | null>();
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
    const file = this.callsOf(this.loaded.program, input.relFilePath);
    // Defensive only: the orchestrator only routes candidates whose file was
    // discovered as a member of THIS project's fileNames.
    if (file === null) return { kind: 'unresolved' };

    // A chunk's stored text runs `context_lines` (MAST_SPEC §6.1) past its
    // declaration, so the name can be matched from a line outside these. That
    // line belongs to a neighbouring declaration, which is a candidate of its
    // own. The window was once padded by five lines to reach it, and the edge
    // was then written from this chunk's symbol: 2,637 of 5,591 checker edges on
    // n8n named a caller that does not contain the call (D154).
    const call = file.calls.get(input.bareName)?.find((c) => c.line >= input.startLine && c.line <= input.endLine);
    if (call === undefined) return { kind: 'non_call_site' };

    const declarations = this.declarationsOf(this.loaded.checker, call.node);
    if (declarations.length === 0) return { kind: 'unresolved' };
    const isQueried = (d: Declaration): boolean => d.filePath === input.queriedFilePath && Math.abs(d.line - input.queriedLine) <= 3;
    if (!declarations.some(isQueried)) return { kind: 'resolves_to_different' };
    // On a value of type `A | B` the name is declared in both. The call may
    // reach the one asked about, so it is neither verified nor dismissed: it
    // stays listed to review, as the resolver's own one-of-several calls are.
    if (new Set(declarations.map((d) => d.owner)).size > 1) return { kind: 'unresolved' };
    const memberLine = decoratedMemberLine(call.node, file.sourceFile);
    return {
      kind: 'resolves_to_queried',
      callLine: call.line,
      context: (file.lines[call.line - 1] ?? '').trim(),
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

  private callsOf(program: Program, relFilePath: string): FileCalls | null {
    const known = this.files.get(relFilePath);
    if (known !== undefined) return known;
    const sourceFile = program.getSourceFile(resolve(this.projectRoot, relFilePath).split(sep).join('/'));
    const file = sourceFile === undefined ? null : { sourceFile, lines: sourceFile.text.split('\n'), calls: callsByName(sourceFile) };
    this.files.set(relFilePath, file);
    return file;
  }

  /** Every place what `name` stands for is declared, behind every import and re-export of it. */
  private declarationsOf(checker: Checker, name: Identifier): readonly Declaration[] {
    const known = this.declarations.get(name);
    if (known !== undefined) return known;
    const symbol = checker.getSymbolAtLocation(name);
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
    const { parent } = node;
    const named = (isClassDeclaration(parent) || isClassExpression(parent) || isInterfaceDeclaration(parent)) && parent.name !== undefined;
    return {
      filePath,
      line: lineAt(sourceFile, node.getStart(sourceFile)),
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
