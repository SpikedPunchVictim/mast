import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { makeProject, writeFiles } from '../../indexer/__tests__/graph-fixture.js';
import { runIndex } from '../../indexer/index.js';
import { resolveConfig, writeStateConfig, type ResolvedConfig } from '../config.js';

// Several servers share a state directory. One that starts while another writes these files
// must read the old text or the new one, never an empty or half-written file (D356).

let dir: string;
let config: ResolvedConfig;
beforeEach(async () => {
  dir = makeProject('one-step');
  writeFiles(dir, { 'a.ts': 'export const a = 1;\n' });
  config = resolveConfig({ projectRoot: dir });
  mkdirSync(config.resolved_state_dir, { recursive: true });
  writeStateConfig(config.resolved_state_dir, config);
  await runIndex(config, { incremental: false });
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

it.each(['config.json', 'index.json', 'file_manifest.json'])('leaves a reader that has %s open its whole old text', async (name) => {
  const path = join(config.resolved_state_dir, name);
  const before = readFileSync(path, 'utf8');
  const reader = openSync(path, 'r');

  try {
    writeFiles(dir, { 'b.ts': 'export const b = 1;\n' });
    writeStateConfig(config.resolved_state_dir, { ...config, context_lines: config.context_lines + 1 });
    await runIndex(config, { incremental: true });

    expect(readFileSync(path, 'utf8')).not.toBe(before);
    expect(readFileSync(reader, 'utf8')).toBe(before);
  } finally {
    closeSync(reader);
  }
  expect(readdirSync(config.resolved_state_dir).filter((entry) => entry.startsWith(`${name}.`))).toEqual([]);
});
