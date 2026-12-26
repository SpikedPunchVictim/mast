import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BEGIN_MARKER, END_MARKER, detectSkillTargets, installSkillInto } from '../skill-install.js';
import { createNodeSetupIo, runSetup } from '../setup-cmd.js';

// What mast writes into is someone's own file. When it cannot put its part in
// or take it out exactly, it has to leave the file and say so (D376 to D378).

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'mast-users-files-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });

const MINE = '# Mine\n\nNever force push.\n';
const block = (text: string): string => `${BEGIN_MARKER}\n\n${text}\n\n${END_MARKER}\n`;

const BROKEN_BLOCKS: readonly (readonly [string, string])[] = [
  ['no end', `${BEGIN_MARKER}\n\nold text\n\n${MINE}`],
  ['no beginning', `old text\n${END_MARKER}\n${MINE}`],
  ['its end above its beginning', `${END_MARKER}\n${MINE}${BEGIN_MARKER}\n`],
  ['a second beginning before its end', `${BEGIN_MARKER}\nold\n${MINE}${block('older')}`],
  ['two copies', `${block('one')}${MINE}${block('two')}`],
];

const LATIN1 = Buffer.from('# R\xe8gles\n', 'latin1');
const UTF16 = Buffer.from('\ufeff# Rules\n', 'utf16le');

function setup(harness: string, options: { remove?: boolean } = {}): { code: number; err: string } {
  const err: string[] = [];
  const io = { ...createNodeSetupIo(), out: () => undefined, err: (line: string) => { err.push(line); } };
  const code = runSetup(
    { harness, projectRoot: root, global: false, check: false, remove: options.remove === true, dryRun: false },
    { installKind: 'global', version: '1.0.0', isTemporary: false, home: join(root, 'home'), cliEntry: '/x/index.js', skillText: 'SKILL TEXT' },
    io,
  );
  return { code, err: err.join('\n') };
}

describe('mast skill --install on a file it cannot change exactly', () => {
  it.each(BROKEN_BLOCKS)('leaves a file whose block has %s', (_name, text) => {
    writeFileSync(join(root, 'CLAUDE.md'), text);

    const [outcome] = installSkillInto(detectSkillTargets(root), 'NEW TEXT');

    expect(outcome).toMatchObject({ changed: false, problem: expect.stringContaining('marker') });
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe(text);
  });

  it.each([['Latin-1', LATIN1], ['UTF-16', UTF16]])('leaves a file in %s', (_name, bytes) => {
    writeFileSync(join(root, 'CLAUDE.md'), bytes);

    const [outcome] = installSkillInto(detectSkillTargets(root), 'NEW TEXT');

    expect(outcome).toMatchObject({ changed: false, problem: expect.stringContaining('UTF-8') });
    expect(readFileSync(join(root, 'CLAUDE.md'))).toEqual(bytes);
  });

  it('still writes the other files', () => {
    writeFileSync(join(root, 'CLAUDE.md'), LATIN1);
    writeFileSync(join(root, 'AGENTS.md'), MINE);

    const outcomes = installSkillInto(detectSkillTargets(root), 'NEW TEXT');

    expect(outcomes.map((o) => [o.target.file, o.changed])).toEqual([['CLAUDE.md', false], ['AGENTS.md', true]]);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain('NEW TEXT');
  });

  it('keeps a byte order mark', () => {
    writeFileSync(join(root, 'CLAUDE.md'), `\ufeff${MINE}`);

    installSkillInto(detectSkillTargets(root), 'NEW TEXT');

    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8').startsWith(`\ufeff${MINE}`)).toBe(true);
  });
});

describe('mast setup on a file it cannot change exactly', () => {
  describe.each([['installing', false], ['removing', true]])('%s', (_name, remove) => {
    it.each(BROKEN_BLOCKS)('leaves a .rules file whose block has %s', (_case, text) => {
      writeFileSync(join(root, '.rules'), text);

      const { code, err } = setup('zed', { remove });

      expect({ code, err }).toEqual({ code: 1, err: expect.stringContaining('.rules') });
      expect(readFileSync(join(root, '.rules'), 'utf8')).toBe(text);
    });

    it('leaves a .rules file in Latin-1', () => {
      writeFileSync(join(root, '.rules'), LATIN1);

      expect(setup('zed', { remove })).toMatchObject({ code: 1, err: expect.stringContaining('UTF-8') });
      expect(readFileSync(join(root, '.rules'))).toEqual(LATIN1);
    });
  });

  it.each(['12345678901234567890', '0.12345678901234567890', '1e400'])('leaves a hooks.json holding %s, which it cannot write back', (number) => {
    mkdirSync(join(root, '.cursor'));
    const text = `{ "version": 1, "mine": ${number}, "hooks": {} }\n`;
    writeFileSync(join(root, '.cursor/hooks.json'), text);

    expect(setup('cursor')).toMatchObject({ code: 1, err: expect.stringContaining(number) });
    expect(readFileSync(join(root, '.cursor/hooks.json'), 'utf8')).toBe(text);
  });

  it.each(['1.0', '1e3', '-0.50', '9007199254740991', '"12345678901234567890"'])('still writes a hooks.json holding %s', (value) => {
    mkdirSync(join(root, '.cursor'));
    writeFileSync(join(root, '.cursor/hooks.json'), `{ "version": 1, "mine": ${value}, "hooks": {} }\n`);

    expect(setup('cursor').code).toBe(0);
    const written = readFileSync(join(root, '.cursor/hooks.json'), 'utf8');
    expect(JSON.parse(written)).toMatchObject({ mine: JSON.parse(value) as string | number });
  });
});
