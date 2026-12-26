#!/usr/bin/env node
/**
 * Runs `pnpm gate` on a snapshot of what is staged, so that the working tree can be edited
 * meanwhile. With `--linux` it runs in a Docker container, as CI does on Ubuntu.
 *
 *   git add … && node eval-suite/gate-snapshot.mjs
 *   git add … && node eval-suite/gate-snapshot.mjs --linux [--image node:24] [--run 'pnpm vitest run <file>']
 *
 * Prints the tree it ran on. The result is about that tree only: before committing, check
 * that `git write-tree` still gives the same. The exit code is the gate's.
 *
 * The container installs the packages from the lockfile, as the native ones differ by system,
 * and so needs the network. It runs as an ordinary user, because tests of unreadable files
 * mean nothing as root. `--cpus` and `--memory` keep it from taking the whole machine. `--run`
 * replaces `pnpm gate`, to repeat what failed; what it shows is not a gate result. On a busy
 * machine the slowest tests can time out; repeat those files before blaming Linux.
 */
import { spawn } from 'node:child_process';
import { realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { THIS_BUILD, git, inScratch } from './workbench.mjs';

const { values: options } = parseArgs({
  options: { linux: { type: 'boolean', default: false }, image: { type: 'string', default: 'node:24' }, cpus: { type: 'string', default: '4' }, memory: { type: 'string', default: '4g' }, run: { type: 'string', default: 'pnpm gate' } },
});
const IN_CONTAINER = [
  'set -e',
  'mkdir -p "$HOME/bin" && corepack enable --install-directory "$HOME/bin" && export PATH="$HOME/bin:$PATH"',
  // Its own copy: the mount is read-only, and git refuses a folder that another user owns.
  'cp -R /snapshot "$HOME/mast"',
  'cd "$HOME/mast"',
  'pnpm install --frozen-lockfile',
  options.run,
].join('\n');

/**
 * Runs a command in a process group of its own and gives its exit code. When this
 * program is stopped, so is the whole group: test workers ignore SIGTERM, and those
 * of a stopped gate ran on for 38 minutes.
 */
async function runGroup(command, args, spawnOptions = {}) {
  const child = spawn(command, args, { ...spawnOptions, stdio: 'inherit', detached: true });
  const signalGroup = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch (err) {
      // The group has ended. macOS says EPERM while its last process is being cleared away.
      if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err;
    }
  };
  // SIGTERM first, so that docker stops its container.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { signalGroup('SIGTERM'); });
  const status = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => { resolve(code ?? 1); });
  });
  signalGroup('SIGKILL');
  return status;
}

const tree = git(THIS_BUILD, 'write-tree');
const commit = git(THIS_BUILD, 'commit-tree', tree, '-p', 'HEAD', '-m', 'gate snapshot');
await inScratch('gate', async (folder) => {
  const at = join(folder, 'mast');
  // By URL, which writes new object files. A plain clone links to those here, and git's own
  // upkeep leaves some of them readable by their owner only.
  git(folder, 'clone', '--quiet', '--no-checkout', pathToFileURL(THIS_BUILD).href, at);
  git(at, 'fetch', '--quiet', THIS_BUILD, commit);
  git(at, 'checkout', '--quiet', '--detach', commit);
  console.log(`tree ${tree}${options.linux ? ` on ${options.image}` : ''}`);
  let status;
  if (options.linux) {
    status = await runGroup('docker', ['run', '--rm', '--init', '--user', 'node', '--cpus', options.cpus, '--memory', options.memory,
      '--env', 'COREPACK_ENABLE_DOWNLOAD_PROMPT=0', '--env', 'CI=1', '--volume', `${at}:/snapshot:ro`, options.image, 'bash', '-c', IN_CONTAINER]);
  } else {
    symlinkSync(realpathSync(join(THIS_BUILD, 'node_modules')), join(at, 'node_modules'));
    status = await runGroup('bash', ['-c', options.run], { cwd: at });
  }
  console.log(`${options.run === 'pnpm gate' ? 'gate' : 'run'} exit ${status} for tree ${tree}`);
  process.exitCode = status;
});
