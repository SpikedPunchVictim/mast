import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { resolveConfig } from '../../../store/config.js';
import { runIndex } from '../../../indexer/index.js';
import { openDatabase } from '../../../graph/db.js';
import { SqliteChunkStore } from '../../../store/sqliteChunkStore.js';
import type { AppContext } from '../../context.js';
import { registerOutlineTool } from '../outline.js';
import { registerSectionTool } from '../section.js';

// mast_outline and mast_section (M4, narrowed after spike s03). The text they
// return is pinned by src/ast/__tests__/markdown-outline.test.ts; these tests
// cover what the handlers add: resolving paths, walking directories, lists,
// and every documented error.

type Handler = (args: Record<string, unknown>) => Promise<{ content: [{ type: string; text: string }] }>;

const GUIDE = '# Guide\nIntro.\n## Install\nRun it.\n### macOS\nbrew.\n## Notes\n### macOS\nmore.\n';

// Two heading layouts a request can be ambiguous across in the way D255 is
// about: a text holding `>` that a path also spells, and that text twice under
// two different ancestors.
const GT_TEXT = '## Foo\na\n### Bar\nb\n## Foo > Bar\nc\n';
const GT_ANCESTOR = '# X\n## A > B\na\n# Y\n## A > B\nb\n';

let root: string;
let outside: string;
let db: ReturnType<typeof openDatabase>;
const handlers = new Map<string, Handler>();

async function call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const handler = handlers.get(name);
  if (handler === undefined) throw new Error(`${name} not registered`);
  const result = await handler(args);
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'mast-doc-read-'));
  outside = mkdtempSync(join(tmpdir(), 'mast-doc-read-outside-'));
  mkdirSync(join(root, 'docs', 'tasks'), { recursive: true });
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(root, 'docs', 'guide.md'), GUIDE);
  writeFileSync(join(root, 'repeat.md'), '# Guide\n## Install\na\n## Usage\nb\n## Install\nc\n');
  writeFileSync(join(root, 'gt-text.md'), GT_TEXT);
  writeFileSync(join(root, 'gt-ancestor.md'), GT_ANCESTOR);
  writeFileSync(join(root, 'docs', 'tasks', 'T-2.md'), '---\ntitle: Second\nstatus: open\n---\nbody\n');
  writeFileSync(join(root, 'docs', 'tasks', 'T-1.md'), '# First task\n');
  writeFileSync(join(root, 'docs', 'code.ts'), 'export const x = 1;\n');
  writeFileSync(join(root, 'node_modules', 'pkg', 'README.md'), '# Vendored\n');
  writeFileSync(join(outside, 'secret.md'), '# Secret\n');
  symlinkSync(join(outside, 'secret.md'), join(root, 'docs', 'escape.md'));

  const config = resolveConfig({ projectRoot: root });
  await runIndex(config, { incremental: false });
  db = openDatabase(config.resolved_state_dir);
  const ctx: AppContext = { db, chunkStore: new SqliteChunkStore(db), config, sessionId: 'doc-read-test' };
  const server = {
    tool(name: string, _description: string, _schema: unknown, handler: Handler) {
      handlers.set(name, handler);
    },
  } as unknown as McpServer;
  registerOutlineTool(server, ctx);
  registerSectionTool(server, ctx);
});

afterAll(async () => {
  await db.destroy();
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('mast_outline', () => {
  it('outlines a Markdown file', async () => {
    const response = await call('mast_outline', { paths: ['docs/guide.md'] });

    expect(response['outline']).toBe([
      'docs/guide.md | 9 lines | 75 chars',
      '1-9 75c # Guide',
      '3-6 35c   ## Install',
      '5-6 16c     ### macOS',
      '7-9 25c   ## Notes',
      '8-9 16c     ### macOS',
    ].join('\n') + '\n');
  });

  it('gives one line per Markdown file under a directory, in path order, leaving out what the index excludes', async () => {
    const response = await call('mast_outline', { paths: ['docs'] });

    expect(response['outline']).toBe([
      'docs/guide.md | Guide',
      'docs/tasks/T-1.md | First task',
      'docs/tasks/T-2.md | Second | status=open',
    ].join('\n') + '\n');
  });

  // D241: an empty outline read the same as "no Markdown here" for a directory the walk leaves out.
  it('reports a directory with no walked Markdown file as an error, not an empty outline (D241)', async () => {
    const response = await call('mast_outline', { paths: ['node_modules/pkg'] });

    expect(response['errors']).toEqual([{
      path: 'node_modules/pkg',
      error: 'no .md file under this directory is in the walk; a directory the walk leaves out (node_modules, an exclude pattern, a dot directory not in include_dot_dirs) is not listed, so name its files one by one',
    }]);
  });

  it('caps directory lines at limit and reports the real total', async () => {
    const response = await call('mast_outline', { paths: ['docs'], limit: 2 });

    expect([String(response['outline']).split('\n').length - 1, response['files_truncated']]).toEqual([2, 3]);
  });

  it('answers the paths it can and reports each one it cannot', async () => {
    const response = await call('mast_outline', {
      paths: ['docs/tasks/T-1.md', 'docs/code.ts', 'docs/missing.md', '../x.md', 'docs/escape.md'],
    });

    expect(response['outline']).toBe('docs/tasks/T-1.md | 1 lines | 13 chars\n1-1 13c # First task\n');
    expect((response['errors'] as { path: string }[]).map((e) => e.path))
      .toEqual(['docs/code.ts', 'docs/missing.md', '../x.md', 'docs/escape.md']);
  });
});

describe('mast_section', () => {
  it('returns a section by heading path and a range by lines, in the order asked', async () => {
    const response = await call('mast_section', {
      sections: [
        { file_path: 'docs/guide.md', heading: 'Notes > macOS' },
        { file_path: 'docs/guide.md', start_line: 3, end_line: 4 },
      ],
    });

    expect(response['sections']).toBe(
      'docs/guide.md:8-9 16c  guide.md > Guide > Notes > macOS\n### macOS\nmore.\n' +
      'docs/guide.md:3-4 19c  guide.md > Guide > Install\n## Install\nRun it.\n',
    );
  });

  it('lists the candidates instead of choosing when a heading is ambiguous', async () => {
    const response = await call('mast_section', { sections: [{ file_path: 'docs/guide.md', heading: 'macOS' }] });

    expect(response['errors']).toEqual([{
      file_path: 'docs/guide.md',
      heading: 'macOS',
      error: 'heading is ambiguous; name it with an ancestor, e.g. "Install > macOS"',
      candidates: ['5-6 guide.md > Guide > Install > macOS', '8-9 guide.md > Guide > Notes > macOS'],
    }]);
  });

  it('points at line ranges when the ancestor path repeats as well (D237)', async () => {
    const response = await call('mast_section', { sections: [{ file_path: 'repeat.md', heading: 'Install' }] });

    expect(response['errors']).toEqual([expect.objectContaining({
      error: 'heading is ambiguous; ask by start_line and end_line from the candidates',
      candidates: ['2-3 repeat.md > Guide > Install', '6-7 repeat.md > Guide > Install'],
    })]);
  });

  it('does not suggest the very path it was asked for (D255)', async () => {
    const response = await call('mast_section', { sections: [{ file_path: 'gt-text.md', heading: 'Foo > Bar' }] });

    expect(response['errors']).toEqual([{
      file_path: 'gt-text.md',
      heading: 'Foo > Bar',
      error: 'heading is ambiguous; ask by start_line and end_line from the candidates',
      candidates: ['3-4 gt-text.md > Foo > Bar', '5-6 gt-text.md > Foo > Bar'],
    }]);
  });

  it('does not suggest an ancestor path that names no heading (D255)', async () => {
    const response = await call('mast_section', { sections: [{ file_path: 'gt-ancestor.md', heading: 'A > B' }] });

    expect(response['errors']).toEqual([{
      file_path: 'gt-ancestor.md',
      heading: 'A > B',
      error: 'heading is ambiguous; ask by start_line and end_line from the candidates',
      candidates: ['2-3 gt-ancestor.md > X > A > B', '5-6 gt-ancestor.md > Y > A > B'],
    }]);
  });

  it.each([
    [{ file_path: 'docs/guide.md', heading: 'Uninstall' }, 'no heading "Uninstall"; call mast_outline for the headings this file has'],
    [{ file_path: 'docs/guide.md', start_line: 10, end_line: 12 }, 'start_line 10 is past the end of the file (9 lines)'],
    [{ file_path: 'docs/guide.md', start_line: 5, end_line: 4 }, 'end_line 4 is before start_line 5'],
    [{ file_path: 'docs/guide.md' }, 'give either heading, or start_line and end_line'],
    [{ file_path: 'docs/guide.md', heading: 'Notes', start_line: 1, end_line: 2 }, 'give either heading, or start_line and end_line'],
    [{ file_path: 'docs/code.ts', start_line: 1, end_line: 1 }, 'not a Markdown file; use mast_exports or mast_signature for code'],
  ])('reports %o as an error rather than guessing', async (request, error) => {
    const response = await call('mast_section', { sections: [request] });

    expect([response['sections'], (response['errors'] as { error: string }[])[0]?.error]).toEqual(['', error]);
  });
});
