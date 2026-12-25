import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../../store/config.js';
import { createCaptureServer, type ToolResult } from '../capture-server.js';
import { registerRoutedTools } from '../root-routing.js';
import { createServedRoots, type ServedRoot } from '../served-roots.js';
import { createTurns } from '../turns.js';

// `index_empty` alone does not say what to do, and the answer depends on why it is empty.
describe('an answer from an index with nothing in it', () => {
  async function askOver(body: object, isIndexing: boolean): Promise<string[]> {
    const home = createCaptureServer();
    home.server.tool('mast_search', 'search', {}, () => Promise.resolve({ content: [{ type: 'text' as const, text: JSON.stringify(body) }] }));
    const served: ServedRoot = { tools: home.tools, beforeQuery: () => Promise.resolve(true), prepare: () => Promise.resolve(), isOnDisk: () => true, close: () => Promise.resolve() };
    const routed = createCaptureServer();
    registerRoutedTools(routed.server, {
      home: served,
      homeConfig: resolveConfig({ projectRoot: process.cwd() }),
      others: createServedRoots(() => Promise.reject(new Error('not asked about'))),
      turns: createTurns(),
      isIndexing: () => isIndexing,
    });
    const tool = routed.tools.get('mast_search');
    if (tool === undefined) throw new Error('mast_search is not registered');
    const answer: ToolResult = await tool.handler({});
    return answer.content.slice(1).map((part) => part.text);
  }

  it('says to ask again while the index is being built', async () => {
    const [note] = await askOver({ results: [], index_empty: true }, true);

    expect(note).toContain('ask again in a moment');
  });

  it('says what to look at when nothing is being built', async () => {
    const [note] = await askOver({ results: [], index_empty: true }, false);

    expect(note).toContain('mast_reindex');
  });

  it('says nothing of it when the index has something, even source that names the field', async () => {
    expect(await askOver({ results: [{ content: '{"index_empty":true}' }] }, true)).toEqual([]);
  });
});
