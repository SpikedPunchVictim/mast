import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const ManifestSchema = z.record(z.string(), z.number());

/**
 * The files of the last index run with their mtimes. One that is missing, or
 * that a disk fault cut short, is empty: every file then counts as new, and the
 * next run compares them all and writes the manifest whole (D382).
 */
export function readFileManifest(stateDir: string): Record<string, number> {
  const path = join(stateDir, 'file_manifest.json');
  if (!existsSync(path)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
  const parsed = ManifestSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}
