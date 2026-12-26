import { rmSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../../graph/db.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import { configFor, indexFull, makeProject, writeFiles } from '../../../indexer/__tests__/graph-fixture.js';
import type { AppContext } from '../../context.js';
import { registerCallersTool } from '../callers.js';
import { registerRenameImpactTool } from '../rename-impact.js';

/**
 * Asked for `Class.method`, a call whose receiver has no known type is in
 * neither list. The count says that it is there.
 */

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: [{ type: string; text: string }] }>;

interface Answer {
  readonly verified_callers: readonly { readonly caller_symbol: string }[];
  readonly potential_matches: readonly { readonly file_path: string; readonly line: number }[];
  readonly summary: { readonly checklist?: string };
  readonly unlinked_calls?: {
    readonly count: number;
    readonly at_least?: true;
    readonly places?: readonly { readonly file_path: string; readonly line: number; readonly context: string }[];
    readonly hint: string;
  };
}

const many = (count: number, method: string): string =>
  Array.from({ length: count }, (_, i) => `export function ${method}${String(i)}(raw: any): void { raw.${method}(); }\n`).join('');

const FILES = {
  'src/draft.ts': `export class Draft {
  save(): void {}
  flush(): void {}
  store(): void {}
  mix(): void {}
  held(): void {}
  listed(): void {}
  unused(): void {}
  crowd(): void {}
  pair(): void {}
}
export class Other { mix(): void {} store(): void {} }
`,
  'src/linked.ts': `import { Draft, Other } from './draft.js';
export function first(d: Draft): void { d.save(); }
export function otherClass(o: Other): void { o.store(); }
`,
  'src/raw.ts': `// before
export function loose(raw: any): void {
  // raw.save() in a comment
  raw.save();
}
export function optional(raw: any): void { raw?.save(); }
export function longer(raw: any): void { raw.saveAll(); raw.Save(); }
raw.save();
`,
  'src/holder.ts': `import type { Draft } from './draft.js';
declare const raw: any;
export class Holder {
  value = raw.held();
  later = (): void => raw.listed();
  run(d: Draft): void { d.held(); }
}
`,
  'src/many.ts': many(11, 'flush'),
  'src/pair.ts': 'declare const raw: any;\nexport const { one, two } = raw.pair();\n',
  'src/crowd.ts': many(1_001, 'crowd'),
  'docs/notes.md': '# Notes\n\nCall `raw.save()` to save.\n',
};

describe.each(['mast_callers', 'mast_rename_impact'])('%s, asked for a method some calls may reach unseen (F5)', (tool) => {
  let dir: string;
  let db: Db;
  let ask: (args: Record<string, unknown>) => Promise<Answer>;

  beforeEach(async () => {
    dir = makeProject('other-declarations');
    writeFiles(dir, FILES);
    await indexFull(dir);
    const config = configFor(dir);
    db = openDatabase(config.resolved_state_dir);
    const ctx: AppContext = { db, chunkStore: new SqliteChunkStore(db), config, sessionId: 'test-session' };
    const handlers = new Map<string, ToolHandler>();
    // mast-assertion-rule-allow: a four-line stand-in for the SDK server that
    // records handlers, the same seam tools.test.ts uses.
    const server = {
      tool(name: string, _description: string, _schema: unknown, handler: ToolHandler) {
        handlers.set(name, handler);
      },
    } as unknown as McpServer;
    registerCallersTool(server, ctx);
    registerRenameImpactTool(server, ctx);
    ask = async (args) => {
      const handler = handlers.get(tool);
      if (handler === undefined) throw new Error(`tool ${tool} is not registered`);
      return JSON.parse((await handler(args)).content[0].text) as Answer;
    };
  });

  afterEach(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists the calls of the name that it could not link', async () => {
    const answer = await ask({ symbol: 'Draft.save' });

    expect(answer.verified_callers.map((c) => c.caller_symbol)).toEqual(['first']);
    expect(answer.unlinked_calls).toMatchObject({
      count: 3,
      places: [
        { file_path: 'src/raw.ts', line: 4, context: 'raw.save();' },
        { file_path: 'src/raw.ts', line: 6 },
        { file_path: 'src/raw.ts', line: 8, context: 'raw.save();' },
      ],
    });
    expect(answer.unlinked_calls).not.toHaveProperty('at_least');
    expect(answer.unlinked_calls?.hint).toContain('Draft.save');
  });

  it('says nothing when no such call is there', async () => {
    expect(await ask({ symbol: 'Draft.unused' })).not.toHaveProperty('unlinked_calls');
  });

  it('leaves out a call linked to a method of another class', async () => {
    expect(await ask({ symbol: 'Draft.store' })).not.toHaveProperty('unlinked_calls');
  });

  it('gives the count alone when the places are many', async () => {
    const answer = await ask({ symbol: 'Draft.flush' });

    expect(answer.unlinked_calls?.count).toBe(11);
    expect(answer.unlinked_calls).not.toHaveProperty('places');
  });

  it('says "at least" when there are too many to read', async () => {
    expect((await ask({ symbol: 'Draft.crowd' })).unlinked_calls).toMatchObject({ count: 1_000, at_least: true });
  });

  it('counts the call that sets a field, though a method of the class has a linked one', async () => {
    expect((await ask({ symbol: 'Draft.held' })).unlinked_calls).toMatchObject({ count: 1, places: [{ file_path: 'src/holder.ts', context: 'value = raw.held()' }] });
  });

  it('counts the call in a field that is a function once', async () => {
    expect((await ask({ symbol: 'Draft.listed' })).unlinked_calls?.count).toBe(1);
  });

  it('counts a line once that is in two pieces of code', async () => {
    expect((await ask({ symbol: 'Draft.pair' })).unlinked_calls?.count).toBe(1);
  });

  it.runIf(tool === 'mast_rename_impact')('names them in the checklist', async () => {
    expect((await ask({ symbol: 'Draft.save' })).summary.checklist).toContain('3 unlinked call(s) to check');
  });

  it('says nothing for a function, whose places are all possible matches', async () => {
    expect(await ask({ symbol: 'loose' })).not.toHaveProperty('unlinked_calls');
  });
});
