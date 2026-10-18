import type { CallerResolution } from '../ast/types.js';

/**
 * Synchronous heuristic resolver for `POTENTIAL_CALL` edges (§10.3.1).
 *
 * Built up per function/method scope during the AST walk, then queried for
 * each call site. It resolves a call's receiver to a callee *symbol name* using
 * a small set of high-frequency, statically-decidable patterns. It does NOT
 * touch the database — whether the resolved name corresponds to a real indexed
 * symbol is decided later, in `insertEdges`' name→id resolution (an unknown
 * name simply yields no edge).
 *
 * Intentionally conservative: false negatives (missed edges) are acceptable;
 * false positives (wrong edges) are not, as they would poison the
 * `verified_callers` contract in `mast_callers`.
 */
export class LocalTypeEnvironment {
  /** Named imports and same-file top-level symbols, by bare name. */
  private readonly bareCallables = new Map<string, CallerResolution>();
  /** Receiver expression (`repo`, `this.repo`) → its resolved type name. */
  private readonly receiverTypes = new Map<string, { type: string; resolution: CallerResolution }>();
  /** `xs` bound to `Foo[]` → `Foo`, the type `xs[i]` and a for-of over `xs` are. */
  private readonly elementTypes = new Map<string, { type: string; resolution: CallerResolution }>();
  /** `p` bound to `Promise<Foo>` → `Foo`, which `.then`'s callback is given (P). */
  private readonly promiseValues = new Map<string, { type: string; resolution: CallerResolution }>();

  /** `import * as ns from './x'`, by local name: the module's specifier as written. */
  private readonly namespaceModules = new Map<string, string>();

  /** `import * as ns from './x'` → `ns.f()` is a call of the `f` that `./x` exports. */
  recordNamespaceImport(localName: string, module: string): void {
    if (!this.namespaceModules.has(localName)) this.namespaceModules.set(localName, module);
  }

  /** The module a namespace import bound `localName` to, or undefined when none did. */
  namespaceModule(localName: string): string | undefined {
    return this.namespaceModules.get(localName);
  }

  /** `import { handleLogin } from './h'` → bare call `handleLogin()` resolves. */
  recordImport(localName: string): void {
    if (!this.bareCallables.has(localName)) this.bareCallables.set(localName, 'import');
  }

  /** A top-level function/const in the same file → bare call resolves to it. */
  recordSameFileSymbol(name: string): void {
    if (!this.bareCallables.has(name)) this.bareCallables.set(name, 'same_file');
  }

  /**
   * A typed receiver binding. `receiver` is the literal receiver expression as
   * it appears before the method call — e.g. `repo` (local/param) or
   * `this.repo` (class field / constructor parameter property).
   */
  recordReceiverType(receiver: string, type: string, resolution: CallerResolution): void {
    if (!this.receiverTypes.has(receiver)) this.receiverTypes.set(receiver, { type, resolution });
  }

  /**
   * An array binding: `receiver` is `xs` or `this.items`, and `type` is what one
   * element is (`Foo` for `Foo[]`), with the rule that placed the binding.
   */
  recordElementType(receiver: string, type: string, resolution: CallerResolution): void {
    if (!this.elementTypes.has(receiver)) this.elementTypes.set(receiver, { type, resolution });
  }

  /**
   * The element type written for `receiver` (`xs: Foo[]` → `Foo`), or null.
   * An array method's callback parameter is one element of what it is called
   * on (R-26).
   */
  elementOf(receiver: string): { readonly type: string; readonly resolution: CallerResolution } | null {
    return this.elementTypes.get(receiver) ?? null;
  }

  /** The value a `Promise<Foo>`-typed `receiver` holds, which `.then` is given (P). */
  recordPromiseValue(receiver: string, type: string, resolution: CallerResolution): void {
    if (!this.promiseValues.has(receiver)) this.promiseValues.set(receiver, { type, resolution });
  }

  /** The value written for `receiver` (`p: Promise<Foo>` → `Foo`), or null. */
  promiseValueOf(receiver: string): { readonly type: string; readonly resolution: CallerResolution } | null {
    return this.promiseValues.get(receiver) ?? null;
  }

  /**
   * The element of `receiver`, as `resolveCall` reads the receiver itself:
   * `xs[i].m()` and `for (const x of xs) x.m()` are calls on `Foo.m`.
   */
  resolveElementCall(receiver: string, method: string): { callee: string; resolution: CallerResolution } | null {
    const binding = this.elementTypes.get(receiver);
    return binding === undefined ? null : { callee: `${binding.type}.${method}`, resolution: binding.resolution };
  }

  /**
   * Resolve a call to `{ callee, resolution }`, or null when the receiver
   * cannot be statically linked.
   *
   * @param receiver - the receiver expression (`repo`, `this.repo`), or null
   *   for a bare call (`foo()`).
   * @param method - the called identifier (the function name for a bare call,
   *   the member name for a receiver call).
   */
  resolveCall(receiver: string | null, method: string): { callee: string; resolution: CallerResolution } | null {
    if (receiver === null) {
      const resolution = this.bareCallables.get(method);
      return resolution === undefined ? null : { callee: method, resolution };
    }
    const binding = this.receiverTypes.get(receiver);
    if (binding === undefined) {
      // No value of that name is bound here, and the file imports or declares
      // the name: `X.make()` on a class. Whether `X` is a class is settled when
      // the edge is stored, by whether `X.make` is a symbol in X's file.
      return this.bareCallables.has(receiver) ? { callee: `${receiver}.${method}`, resolution: 'static_method' } : null;
    }
    return { callee: `${binding.type}.${method}`, resolution: binding.resolution };
  }
}
