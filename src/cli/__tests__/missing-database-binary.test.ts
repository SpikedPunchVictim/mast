import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { runCli } from '../program.js';

/** Runs a command that fails as `better-sqlite3` does when its binary was never fetched. */
async function runFailingWith(message: string): Promise<{ readonly exitCode: 1 | undefined; readonly written: string }> {
  const program = new Command();
  program.command('index').action(() => {
    throw new Error(message);
  });
  let written = '';
  const exitCode = await runCli(['node', 'mast', 'index'], (text) => { written += text; }, program);
  return { exitCode, written };
}

describe('a mast installed without the binary of better-sqlite3 (D398)', () => {
  it('says which command installs it, in place of a stack trace', async () => {
    const { exitCode, written } = await runFailingWith(
      'Could not locate the bindings file. Tried:\n → /x/node_modules/better-sqlite3/build/better_sqlite3.node',
    );

    expect(exitCode).toBe(1);
    expect(written).toContain('--allow-build=better-sqlite3');
    expect(written).not.toContain('Tried:');
  });

  it('leaves the error of another missing binary as it is', async () => {
    await expect(
      runFailingWith('Could not locate the bindings file. Tried:\n → /x/node_modules/other/build/other.node'),
    ).rejects.toThrow('Could not locate the bindings file');
  });
});
