import { join } from 'node:path';
import { z } from 'zod';
import { comparePackageVersions } from './upgrade-cmd.js';

/**
 * The `mast` server in a repository's `.mcp.json`, which Claude Code reads in every
 * checkout and worktree of it. `npx` with a fixed version is the one command that works in
 * a new worktree with nothing installed, and gives everyone the same mast (ADR 022).
 */

const PACKAGE = '@spikedpunch/mast';
/** The package at a fixed version. A tag, a range or no version is somebody's choice, and is kept. */
const PINNED = /^@spikedpunch\/mast@(\d+\.\d+\.\d+\S*)$/;

const serverShape = z.looseObject({ command: z.string().optional(), args: z.array(z.string()).optional() });
const fileShape = z.looseObject({ mcpServers: z.record(z.string(), z.unknown()).optional() });

export type McpPlan =
  | {
      readonly ok: true;
      /** The whole file's next value, or null when nothing but mast was in it. Meaningless when `status` is one that writes nothing. */
      readonly next: object | null;
      readonly status: 'installed' | 'updated' | 'removed' | 'current' | 'kept' | 'absent';
    }
  | { readonly ok: false; readonly problem: string };

export function mcpFilePath(projectRoot: string): string {
  return join(projectRoot, '.mcp.json');
}

/** The version `.mcp.json` starts, or null when it does not start mast through `npx` at a fixed one. */
function pinnedVersionOf(server: unknown): string | null {
  const read = serverShape.safeParse(server);
  if (!read.success || read.data.command !== 'npx') return null;
  for (const arg of read.data.args ?? []) {
    const version = PINNED.exec(arg)?.[1];
    if (version !== undefined) return version;
  }
  return null;
}

/** Whether the text of a `.mcp.json` pins mast, so that upgrading mast leaves it on the old version. */
export function pinsMast(text: string | null): boolean {
  return text !== null && /"@spikedpunch\/mast@\d/.test(text);
}

/**
 * Plans the one entry named `mast`. Everything else in the file is handed back as it was,
 * and so is an entry that starts mast some other way.
 */
export function planMcpFile(existing: unknown, version: string, remove: boolean): McpPlan {
  const file = existing ?? {};
  const read = fileShape.safeParse(file);
  if (!read.success) return { ok: false, problem: 'unexpected structure (mcpServers is not an object)' };
  // A copy of the original, not zod's result: that would reorder the file's keys.
  const next = structuredClone(file) as { mcpServers?: { [name: string]: unknown } };
  const server = next.mcpServers?.['mast'];
  const pinned = pinnedVersionOf(server);

  if (remove) {
    if (server === undefined) return { ok: true, next, status: 'absent' };
    if (pinned === null) return { ok: true, next, status: 'kept' };
    delete next.mcpServers?.['mast'];
    if (next.mcpServers !== undefined && Object.keys(next.mcpServers).length === 0) delete next.mcpServers;
    return { ok: true, next: Object.keys(next).length === 0 ? null : next, status: 'removed' };
  }

  if (server === undefined) {
    next.mcpServers = {
      ...next.mcpServers,
      mast: { type: 'stdio', command: 'npx', args: ['-y', `${PACKAGE}@${version}`, 'serve'] },
    };
    return { ok: true, next, status: 'installed' };
  }
  if (pinned === null) return { ok: true, next, status: 'kept' };
  // Never back: a teammate with an older mast must not take everyone else's down with it.
  if (comparePackageVersions(pinned, version) >= 0) return { ok: true, next, status: 'current' };
  const known = serverShape.parse(server);
  next.mcpServers = {
    ...next.mcpServers,
    // Only the version: other arguments and settings are the user's.
    mast: { ...known, args: (known.args ?? []).map((arg) => (PINNED.test(arg) ? `${PACKAGE}@${version}` : arg)) },
  };
  return { ok: true, next, status: 'updated' };
}
