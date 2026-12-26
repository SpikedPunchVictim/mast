import { expect, it } from 'vitest';
import { resolveConfig } from '../../store/config.js';
import { createCaptureServer, type CapturedTool } from '../capture-server.js';
import { registerRoutedTools } from '../root-routing.js';
import { createServedRoots } from '../served-roots.js';
import { createTurns } from '../turns.js';

it('begins no spare work until a question is answered, not only until the index is up to date', async () => {
  const log: string[] = [];
  const turns = createTurns();
  let spare: Promise<void> = Promise.resolve();
  const server = createCaptureServer();
  registerRoutedTools(server.server, {
    turns,
    homeConfig: resolveConfig({ projectRoot: process.cwd() }),
    others: createServedRoots(() => Promise.reject(new Error('not asked about'))),
    home: {
      // What a round does as it ends: hands the files it left waiting to the background.
      beforeQuery: () => {
        spare = turns.spare(async () => { log.push('spare'); });
        return Promise.resolve(true);
      },
      tools: new Map<string, CapturedTool>([['mast_callers', {
        description: '',
        schemaShape: {},
        handler: async () => {
          await new Promise((resolve) => { setImmediate(resolve); });
          log.push('answered');
          return { content: [{ type: 'text', text: '' }] };
        },
      }]]),
      prepare: () => Promise.resolve(),
      isOnDisk: () => true,
      close: () => Promise.resolve(),
    },
  });

  await server.tools.get('mast_callers')?.handler({});
  await spare;

  expect(log).toEqual(['answered', 'spare']);
});
