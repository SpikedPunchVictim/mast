import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractFile } from '../extract.js';
import { SyntaxNode } from '../syntax-tree.js';

/**
 * Placing each call of a class by reading the whole class again made a class of
 * 400 methods take 900,000 reads (D325). They are counted here instead of
 * timed, so the test says the same on a busy machine.
 */
const COUNTED = ['children', 'namedChildren'] as const;

/** A class of `methods` methods, each making calls on a parameter and on a field. */
const classOf = (methods: number): string => {
  const body = Array.from({ length: methods }, (_, i) => `  m${String(i)}(tool: Tool): void { const t = tool; t.run(); this.log.write(); }`);
  return ["import type { Log, Tool } from './tool.js';", 'export class Big {', '  constructor(private readonly log: Log) {}', ...body, '}', ''].join('\n');
};

describe('how often extraction reads the children of a node', () => {
  const original = new Map(COUNTED.map((name) => [name, Object.getOwnPropertyDescriptor(SyntaxNode.prototype, name)]));
  let root: string;
  let reads = 0;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mast-node-reads-'));
    for (const [name, descriptor] of original) {
      const read = descriptor?.get;
      if (read === undefined) throw new Error(`a node has no getter named ${name}`);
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
