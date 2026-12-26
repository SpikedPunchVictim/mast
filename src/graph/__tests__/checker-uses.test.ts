import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runIndex } from '../../indexer/index.js';
import { collectPotentialMatches } from '../../mcp/tools/_helpers.js';
import { resolveConfig } from '../../store/config.js';
import { SqliteChunkStore } from '../../store/sqliteChunkStore.js';
import { runCheckerPass } from '../checker-resolver.js';
import { openDatabase, type Db } from '../db.js';
import { querySymbolByName, queryVerifiedCallers } from '../queries.js';
import { NativeTsProjects } from '../ts-projects.js';

// The pass with the real compiler over one project, read the way
// mast_callers and mast_rename_impact read it: a use that is not verified has
// to stay on the list to review, or it is in neither (D369, D370, D371).

const FILES: Readonly<Record<string, string>> = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', moduleResolution: 'nodenext', jsx: 'preserve' },
    include: ['src'],
  }),
  'package.json': '{"type":"module"}',
  'src/parser.ts': `export function parse(text: string): string { return text; }

export class Parser {
  parse(text: string): number { return text.length; }
}
export function table(): { p: Parser } { return { p: new Parser() }; }
`,
  'src/callsMethod.ts': `import { table } from './parser.js';
export function callsMethod() {
  const { p } = table();
  return p.parse('x');
}
`,
  'src/shape.ts': `export abstract class Shape { abstract area(): number; }
export class Square extends Shape { area() { return 1; } }
export function make() { return new Square(); }
`,
  'src/callsArea.ts': `import { make } from './shape.js';





export function callsArea() { const s = make(); return s.area(); }
`,
  'src/lib.tsx': `export function save() { return 1; }
export function dec(_target: unknown, _context: unknown) {}
export function tag(_parts: TemplateStringsArray) { return ''; }
export function View() { return null; }
/** Said before it. */
export const
  late = () => 1;
export class Service {
  /** Said before it. */
  @(dec as never)
  run() { return 1; }
}
export function service() { return { s: new Service() }; }
`,
  'src/both.ts': `import { save } from './lib.js';
export function callsBoth(cache: { save(): void }) {
  cache.save();
  return save!();
}
`,
  'src/bang.ts': "import { save } from './lib.js';\nexport function bang() { return save!(); }\n",
  'src/cast.ts': "import { save } from './lib.js';\nexport function cast() { return (save as () => number)(); }\n",
  'src/comma.ts': "import { save } from './lib.js';\nexport function comma() { return (0, save)(); }\n",
  'src/tagged.ts': "import { tag } from './lib.js';\nexport function tagged() { return (tag!)`x`; }\n",
  'src/passed.ts': "import { save } from './lib.js';\nexport function passed() { return [1].map(save); }\n",
  'src/shorthand.ts': "import { save } from './lib.js';\nexport function shorthand() { return { save }; }\n",
  'src/taken.ts': "import * as lib from './lib.js';\nexport function taken() { const { save } = lib; return save(); }\n",
  'src/page.tsx': "import { View } from './lib.js';\nexport function page() { return <View />; }\n",
  'src/decorated.ts': "import { dec } from './lib.js';\n@dec\nexport class Decorated {}\n",
  'src/members.ts': `import { dec } from './lib.js';
export class Members {
  @dec field = 1;
  @dec method() {}
}
`,
  'src/late.ts': "import * as lib from './lib.js';\nexport function callsLate() { const l = lib; return (l.late)(); }\n",
  'src/callsRun.ts': "import { service } from './lib.js';\nexport function callsRun() { const { s } = service(); return s.run(); }\n",
  'src/other.ts': "export function other(cache: { save(): void }) { cache.save(); }\nexport function mentions() { return 'save'; } // save\n",
  'src/namespace.ts': "import * as save from './shape.js';\nexport function namespace() { return save.make(); }\n",
  'src/holder.ts': `import { save } from './lib.js';
export class Holder {
  method() { return save!(); }

  field = save!();
}
`,
};

let root: string;
let db: Db;
let chunkStore: SqliteChunkStore;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'mast-checker-uses-'));
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const config = resolveConfig({ projectRoot: root });
  await runIndex(config, { incremental: false });
  db = openDatabase(config.resolved_state_dir);
  chunkStore = new SqliteChunkStore(db);
  await runCheckerPass(db, chunkStore, config);
});

afterAll(async () => {
  await db.destroy();
  rmSync(root, { recursive: true, force: true });
});

async function usesOf(name: string, filePath: string): Promise<{ readonly verified: string[]; readonly review: string[] }> {
  const [symbol] = await querySymbolByName(db, name, filePath);
  const callers = await queryVerifiedCallers(db, [symbol!.id], false);
  const { matches } = await collectPotentialMatches(db, chunkStore, symbol!.id, name, callers);
  return { verified: callers.map((c) => c.caller_symbol).sort(), review: matches.map((m) => m.context).sort() };
}

describe('a call of another declaration near the one asked about (D369)', () => {
  it('is not a caller of the function three lines above the method', async () => {
    expect((await usesOf('parse', 'src/parser.ts')).verified).toEqual([]);
  });

  it('still finds a constant whose name is on the line after `const`', async () => {
    expect((await usesOf('late', 'src/lib.tsx')).verified).toEqual(['callsLate']);
  });

  it.each([
    ['src/callsMethod.ts', 'Parser.parse', 'src/parser.ts', 'resolves_to_queried'],
    ['src/callsArea.ts', 'Square.area', 'src/shape.ts', 'resolves_to_queried'],
    ['src/callsArea.ts', 'Shape.area', 'src/shape.ts', 'resolves_to_different'],
    ['src/callsRun.ts', 'Service.run', 'src/lib.tsx', 'resolves_to_queried'],
  ])('the call in %s against %s: %s, %s', async (caller, name, declaredIn, kind) => {
    const [symbol] = await querySymbolByName(db, name, declaredIn);
    const resolver = new NativeTsProjects(root);
    try {
      const [project] = resolver.discoverProjects().projects;
      const answer = resolver.loadProgram(project!).classify({
        relFilePath: caller,
        bareName: name.slice(name.indexOf('.') + 1),
        startLine: 1,
        endLine: 99,
        queriedFilePath: declaredIn,
        queriedLine: symbol!.line,
      });
      expect(answer.kind).toBe(kind);
    } finally {
      resolver.close();
    }
  });
});

describe('every use of the name is judged (D370)', () => {
  it('verifies the second call when the first is of something else', async () => {
    expect((await usesOf('save', 'src/lib.tsx')).verified).toContain('callsBoth');
  });

  it("verifies a class's own call after one in its method", async () => {
    expect((await usesOf('save', 'src/lib.tsx')).verified).toEqual(expect.arrayContaining(['Holder', 'Holder.method']));
  });

  it('dismisses what only calls something else', async () => {
    const { verified, review } = await usesOf('save', 'src/lib.tsx');
    expect([...verified, ...review]).not.toContain('other');
  });

  it('dismisses the name of a whole module, which has no declaration around it', async () => {
    const { verified, review } = await usesOf('save', 'src/lib.tsx');
    expect([...verified, ...review]).not.toContain('namespace');
  });

  it('dismisses a comment and a string', async () => {
    const { verified, review } = await usesOf('save', 'src/lib.tsx');
    expect([...verified, ...review]).not.toContain('mentions');
  });
});

describe('a use that is not a plain call (D371)', () => {
  it.each([
    ['save', 'bang', 'f!()'],
    ['save', 'cast', '(f as T)()'],
    ['save', 'comma', '(0, f)()'],
    ['tag', 'tagged', '(f!)`x`'],
  ])('verifies the call of %s in %s: %s', async (name, caller) => {
    expect((await usesOf(name, 'src/lib.tsx')).verified).toContain(caller);
  });

  it.each([
    ['save', 'passed', 'map(f)'],
    ['save', 'shorthand', '{ f }'],
    ['save', 'taken', 'const { f } = module'],
    ['View', 'page', '<View />'],
    ['dec', 'Decorated', '@dec on a class'],
    ['dec', 'Members', '@dec on a member'],
  ])('leaves the use of %s in %s to review: %s', async (name, user) => {
    const { verified, review } = await usesOf(name, 'src/lib.tsx');
    expect([...verified, ...review]).toContain(user);
  });
});
