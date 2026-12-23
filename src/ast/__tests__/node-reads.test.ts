import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractFile } from '../extract.js';

/**
 * Extraction time is mostly calls into the tree-sitter binding. Reading one is
 * counted here instead of timed, so the test says the same on a busy machine
 * (D325).
 */
const COUNTED = ['type', 'children', 'namedChildren'] as const;
const { SyntaxNode } = createRequire(import.meta.url)('tree-sitter') as { SyntaxNode: { prototype: object } };

/** A class of `methods` methods, each making calls on a parameter and on a field. */
const classOf = (methods: number): string => {
  const body = Array.from({ length: methods }, (_, i) => `  m${String(i)}(tool: Tool): void { const t = tool; t.run(); this.log.write(); }`);
  return ["import type { Log, Tool } from './tool.js';", 'export class Big {', '  constructor(private readonly log: Log) {}', ...body, '}', ''].join('\n');
};

describe('how often extraction reads a node through the binding', () => {
  const original = new Map(COUNTED.map((name) => [name, Object.getOwnPropertyDescriptor(SyntaxNode.prototype, name)]));
  let root: string;
  let reads = 0;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mast-node-reads-'));
    for (const [name, descriptor] of original) {
      const read = descriptor?.get;
      if (read === undefined) throw new Error(`the binding has no getter named ${name}`);
      Object.defineProperty(SyntaxNode.prototype, name, {
        configurable: true,
        get(this: unknown): unknown {
          reads += 1;
          return read.call(this);
        },
      });
    }
  });
  afterEach(() => {
    for (const [name, descriptor] of original) if (descriptor !== undefined) Object.defineProperty(SyntaxNode.prototype, name, descriptor);
    rmSync(root, { recursive: true, force: true });
  });

  const readsFor = (methods: number): number => {
    const file = join(root, `big${String(methods)}.ts`);
    writeFileSync(file, classOf(methods));
    reads = 0;
    extractFile(file, root, 3, 100, 3);
    return reads;
  };

  it('grows with the size of the file, not with its square', () => {
    const small = readsFor(100);

    const large = readsFor(400);

    expect(large / small).toBeLessThan(5);
  });
});
