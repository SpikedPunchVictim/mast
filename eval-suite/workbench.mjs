/**
 * What the performance tools share: a scratch copy of a checkout, one timed index run, and
 * a real `mast serve` to ask. Not a check itself.
 *
 * `build` is always a folder with mast's `dist/` in it, so that two builds can be compared.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export const THIS_BUILD = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const cliOf = (build) => join(resolve(build), 'dist', 'cli', 'index.js');
export const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();

/** Runs `work` with a new folder, and removes the folder after. */
export async function inScratch(name, work) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), `mast-${name}-`)));
  try {
    return await work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** A clone to edit, so that the checkout it was made from is only read. */
export function cloneTo(folder, checkout) {
  execFileSync('git', ['clone', '--quiet', '--shared', resolve(checkout), folder]);
  git(folder, 'checkout', '--quiet', '--detach', git(resolve(checkout), 'rev-parse', 'HEAD'));
  return folder;
}

/** What `time` reports of a run: BSD's words on macOS, GNU's elsewhere. */
export function readTime(stderr, platform = process.platform) {
  const read = (pattern) => Number(pattern.exec(stderr)?.[1]);
  return platform === 'darwin'
    ? { cpuMs: Math.round((read(/([\d.]+) user/) + read(/([\d.]+) sys/)) * 1000), peakMb: Math.round(read(/(\d+)\s+maximum resident/) / 2 ** 20) }
    : { cpuMs: Math.round((read(/User time \(seconds\): ([\d.]+)/) + read(/System time \(seconds\): ([\d.]+)/)) * 1000), peakMb: Math.round(read(/Maximum resident set size.*: (\d+)/) / 1024) };
}

/** Runs `mast index` under `time`. CPU time is the figure to trust on a busy machine. */
export function timedIndex({ build = THIS_BUILD, repo, state, flags = [] }) {
  const from = performance.now();
  const run = spawnSync('/usr/bin/time', [process.platform === 'darwin' ? '-l' : '-v', process.execPath, cliOf(build), 'index', repo, '--state-dir', state, ...flags], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const ms = performance.now() - from;
  if (run.status !== 0) throw new Error(`mast index failed: ${run.stderr?.slice(-2000) ?? run.error}`);
  return { ms: Math.round(ms), ...readTime(run.stderr) };
}

/**
 * Starts `mast serve` in `repo` and gives `work` a way to ask it. `log()` is what the
 * server has written to stderr. The server is stopped however `work` ends.
 */
export async function withServer({ build = THIS_BUILD, repo, state, flags = [], nodeFlags = [] }, work) {
  const client = new Client({ name: 'mast-workbench', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...nodeFlags, cliOf(build), 'serve', ...flags],
    cwd: repo,
    env: { ...process.env, ...(state === undefined ? {} : { MAST_STATE_DIR: state }) },
    stderr: 'pipe',
  });
  let log = '';
  transport.stderr.on('data', (data) => { log += data; });
  await client.connect(transport);
  const ask = async (tool, args) => {
    const from = performance.now();
    const response = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 300_000 });
    const text = response.content[0]?.text ?? '';
    const failed = response.isError === true;
    // What the server says beside the answer, such as that the index is still catching up.
    const notes = response.content.slice(1).map((part) => part.text);
    return { ms: Math.round(performance.now() - from), failed, text, notes, body: failed ? undefined : JSON.parse(text) };
  };
  try {
    return await work({ ask, pid: transport.pid, log: () => log });
  } finally {
    await client.close();
  }
}

export const memoryMbOf = (pid) => Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })) / 1024);
export const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

/** Prints `usage` and exits 2 unless there are at least `least` positionals. */
export function needArguments(positionals, least, usage) {
  if (positionals.length >= least) return;
  process.stderr.write(`usage: ${usage}\n`);
  process.exit(2);
}
