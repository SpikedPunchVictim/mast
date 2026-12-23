import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractFile } from '../extract.js';

/**
 * The binding hands out one JavaScript object per syntax node only for as long
 * as that object is alive: it holds them weakly, so after a garbage collection
 * the same node can be read as another object. Code that compares nodes with
 * `===` then answers by when the collector ran (D324).
 *
 * With the binding's cache switched off no two reads of a node ever return the
 * same object, which is the worst a collection can do, on every run.
 */
interface WrapperCache {
  _cacheNode: (node: unknown) => void;
  _cacheNodes: (nodes: unknown) => void;
}
const { Tree } = createRequire(import.meta.url)('tree-sitter') as { Tree: { prototype: WrapperCache } };

const CASES: readonly (readonly [string, string])[] = [
  [
    'a call on the scope parameter inside a callback another file declares',
    `import { autorun } from './obs.js';
import type { Conn } from './conn.js';
export class Registry {
  record(server: { readonly connection?: Conn }): void {
    const connection = server.connection;
    autorun((reader) => { connection?.available.read(reader); });
  }
}
`,
  ],
  [
    'an await the grammar puts on a generic call that is not the end of the chain',
    `import type { Client } from './client.js';
export async function load(client: Client): Promise<void> {
  (await client.fetch<string>()).open();
}
`,
  ],
];

describe('extraction does not depend on node object identity', () => {
  const cache = { one: Tree.prototype._cacheNode, many: Tree.prototype._cacheNodes };
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mast-node-identity-'));
  });
  afterEach(() => {
    Tree.prototype._cacheNode = cache.one;
    Tree.prototype._cacheNodes = cache.many;
    rmSync(root, { recursive: true, force: true });
  });

  it.each(CASES)('reads the same calls when no node object is reused: %s', (_name, source) => {
    const file = join(root, 'a.ts');
    writeFileSync(file, source);
    const reused = extractFile(file, root, 3, 100, 3);
    Tree.prototype._cacheNode = () => undefined;
    Tree.prototype._cacheNodes = () => undefined;

    const fresh = extractFile(file, root, 3, 100, 3);

    expect(reused.edges.length).toBeGreaterThan(0);
    expect(fresh).toEqual(reused);
  });
});
