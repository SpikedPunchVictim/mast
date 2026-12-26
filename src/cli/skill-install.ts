import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTextToChange } from './text-file.js';

/**
 * `mast skill --install` — splices the MAST instructions into a project's agent config.
 *
 * Two rules shape this, both about not surprising someone. It writes only into files that
 * ALREADY exist — creating a `CLAUDE.md` in a repo that deliberately has none is not a
 * decision this tool gets to make. And it writes inside a marked block, so re-running
 * after an upgrade replaces the previous copy instead of appending a second one; two
 * copies of the skill in a prompt is worse than none, because after the next upgrade they
 * disagree with each other.
 *
 * It is never automatic. `mast skill` prints; `--install` writes, and `--dry-run` shows
 * exactly what would change first. These files are hand-curated and committed, and a tool
 * that edits them uninvited is a tool that turns up in someone's `git diff` unannounced.
 */

export const BEGIN_MARKER = '<!-- BEGIN mast skill — managed by `mast skill --install`, edits here are overwritten -->';
export const END_MARKER = '<!-- END mast skill -->';

export interface SkillTarget {
  /** Path relative to the project root, as displayed. */
  readonly file: string;
  /** Absolute path. */
  readonly path: string;
  /** The agent this file configures, for the confirmation line. */
  readonly agent: string;
}

const CANDIDATES: readonly { file: string; agent: string }[] = [
  { file: 'CLAUDE.md',                        agent: 'Claude Code / Claude Desktop' },
  { file: 'AGENTS.md',                        agent: 'Codex and other AGENTS.md readers' },
  { file: '.cursorrules',                     agent: 'Cursor' },
  { file: '.windsurfrules',                   agent: 'Windsurf' },
  { file: '.github/copilot-instructions.md',  agent: 'GitHub Copilot' },
];

/** The files `--install` is willing to write into, relative to the project root. */
export const SKILL_TARGET_FILES: readonly string[] = CANDIDATES.map((c) => c.file);

/** Agent config files that exist in this project. Never invents one. */
export function detectSkillTargets(projectRoot: string): readonly SkillTarget[] {
  return CANDIDATES
    .map((c) => ({ ...c, path: join(projectRoot, c.file) }))
    .filter((c) => existsSync(c.path));
}

/**
 * Where the managed block is in `text`, from its first marker to the end of its last, or null
 * when there is none.
 *
 * @throws Error unless the markers are exactly one beginning with one end after it. With one
 * missing there is no telling where the block stops and the user's text goes on (D376).
 */
export function findSkillBlock(text: string): { readonly start: number; readonly end: number } | null {
  const begins = text.split(BEGIN_MARKER).length - 1;
  const ends = text.split(END_MARKER).length - 1;
  if (begins === 0 && ends === 0) return null;
  const start = text.indexOf(BEGIN_MARKER);
  const end = text.indexOf(END_MARKER);
  if (begins !== 1 || ends !== 1 || end < start) {
    throw new Error(
      `the markers around mast's block are not one "BEGIN mast skill" line with one "END mast skill" line after it ` +
      `(found ${begins} and ${ends}). Delete mast's text and its marker lines by hand, then run the command again`,
    );
  }
  return { start, end: end + END_MARKER.length };
}

/**
 * Inserts or replaces the managed block. Returns the content unchanged when the block is
 * already present and identical, so a re-run is a genuine no-op rather than a whitespace diff.
 *
 * @throws Error when the block's markers are damaged, see {@link findSkillBlock}.
 */
export function spliceSkillBlock(existing: string, skillText: string): string {
  const block = `${BEGIN_MARKER}\n\n${skillText.trimEnd()}\n\n${END_MARKER}`;
  const found = findSkillBlock(existing);
  if (found !== null) return existing.slice(0, found.start) + block + existing.slice(found.end);
  const base = existing.trimEnd();
  return base === '' ? block + '\n' : `${base}\n\n${block}\n`;
}

export interface InstallOutcome {
  readonly target: SkillTarget;
  readonly changed: boolean;
  /** Why the file was left as it is, when mast could not change it without damage. */
  readonly problem?: string;
}

export function installSkillInto(
  targets: readonly SkillTarget[],
  skillText: string,
  options: { dryRun?: boolean } = {},
): readonly InstallOutcome[] {
  return targets.map((target) => {
    try {
      const before = existsSync(target.path) ? readTextToChange(target.path) : '';
      const after = spliceSkillBlock(before, skillText);
      const changed = after !== before;
      if (changed && options.dryRun !== true) writeFileSync(target.path, after);
      return { target, changed };
    } catch (error) {
      // One file mast cannot write is no reason to leave the others out of date.
      return { target, changed: false, problem: error instanceof Error ? error.message : String(error) };
    }
  });
}
