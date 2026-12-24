import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { totalmem } from 'node:os';
import { join } from 'node:path';

const READ_THROUGH = `
const { closeSync, openSync, readSync } = require('node:fs');
const fd = openSync(process.argv[1], 'r');
const buffer = Buffer.allocUnsafe(1 << 20);
let total = 0;
for (let n; (n = readSync(fd, buffer, 0, buffer.length, null)) > 0;) total += n;
closeSync(fd);
process.stdout.write(String(total));
`;

/**
 * Reads the index file through once, so that the system holds it in memory
 * before SQLite asks for it page by page (ADR 024, X-18). Resolves to the bytes
 * read: 0 when there is no index, when it is larger than `limitBytes`, or when
 * reading it failed. Never rejects, because nothing depends on it but speed.
 *
 * In a process of its own, and it has to stay there. Closing any handle on a
 * file drops every POSIX lock its process holds on it, SQLite's included.
 *
 * @param limitBytes a quarter of the machine's memory unless given: a larger
 * file would push out what other programs keep there.
 */
export function warmIndex(stateDir: string, limitBytes: number = totalmem() / 4): Promise<number> {
  const path = join(stateDir, 'graph.db');
  const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  if (size === 0 || size > limitBytes) return Promise.resolve(0);
  return new Promise((resolve) => {
    execFile(process.execPath, ['-e', READ_THROUGH, path], { windowsHide: true }, (error, stdout) => {
      resolve(error === null ? Number(stdout) : 0);
    }).unref();
  });
}
