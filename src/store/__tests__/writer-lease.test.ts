// The writer lease (ADR 021): one holder per state directory, visible in writer.json.
// Real files in a temp directory, because the library's behaviour is the thing under test.

import { mkdirSync, mkdtempSync, rmSync, existsSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { createFileWriterLease, readWriterRecord, WRITER_RECORD_FILE } from '../writer-lease.js';

const IDENTITY = { mast_version: '0.5.0', schema_version: '1.4.0' };

// proper-lockfile floors `stale` at 2000ms, so 2000 is the fastest a compromise
// can be observed. Same constant and wait as lock-compromised.test.ts.
const FAST_STALE_MS = 2_000;
const PAST_REFRESH_MS = 1_400;

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function tmpStateDir(): string {
  dir = mkdtempSync(join(tmpdir(), 'mast-writer-lease-'));
  return dir;
}

describe('createFileWriterLease', () => {
  it('gives a second lease on the same state directory false while the first holds it', async () => {
    const stateDir = tmpStateDir();
    const first = createFileWriterLease({ stateDir, identity: IDENTITY });
    const second = createFileWriterLease({ stateDir, identity: IDENTITY });
    expect(await first.tryAcquire()).toBe(true);

    const secondGot = await second.tryAcquire();

    await first.release();
    expect(secondGot).toBe(false);
  });

  it('gives a second lease true once the first has released', async () => {
    const stateDir = tmpStateDir();
    const first = createFileWriterLease({ stateDir, identity: IDENTITY });
    const second = createFileWriterLease({ stateDir, identity: IDENTITY });
    await first.tryAcquire();
    await first.release();

    const secondGot = await second.tryAcquire();

    await second.release();
    expect(secondGot).toBe(true);
  });

  it('writes writer.json when the lease is acquired', async () => {
    const stateDir = tmpStateDir();
    const lease = createFileWriterLease({ stateDir, identity: IDENTITY });

    await lease.tryAcquire();

    const written = existsSync(join(stateDir, WRITER_RECORD_FILE));
    await lease.release();
    expect(written).toBe(true);
  });

  it('removes writer.json when the lease is released', async () => {
    const stateDir = tmpStateDir();
    const lease = createFileWriterLease({ stateDir, identity: IDENTITY });
    await lease.tryAcquire();

    await lease.release();

    expect(existsSync(join(stateDir, WRITER_RECORD_FILE))).toBe(false);
  });

  it('calls onLost once when another process takes the lock away while it is held', async () => {
    const stateDir = tmpStateDir();
    const lease = createFileWriterLease({ stateDir, identity: IDENTITY, staleMs: FAST_STALE_MS });
    let lostCount = 0;
    lease.onLost(() => { lostCount++; });
    await lease.tryAcquire();

    // What another process does when it judges our lock stale.
    rmSync(join(stateDir, 'writer.lock'), { recursive: true, force: true });
    await new Promise((r) => setTimeout(r, PAST_REFRESH_MS));

    await expect(lease.release()).resolves.toBeUndefined();
    expect(lostCount).toBe(1);
  });
});

describe('readWriterRecord', () => {
  it('returns the record the holder wrote', async () => {
    const stateDir = tmpStateDir();
    const lease = createFileWriterLease({ stateDir, identity: IDENTITY });
    await lease.tryAcquire();

    const record = readWriterRecord(stateDir);

    await lease.release();
    expect(record).toEqual({
      pid: process.pid,
      started_at: expect.any(String),
      mast_version: '0.5.0',
      schema_version: '1.4.0',
    });
  });

  // The lease is held in the next three, so a null can only come from the file.
  it('returns null when writer.json is malformed JSON', async () => {
    const stateDir = tmpStateDir();
    const lease = createFileWriterLease({ stateDir, identity: IDENTITY });
    await lease.tryAcquire();
    writeFileSync(join(stateDir, WRITER_RECORD_FILE), '{"pid": 12,');

    const record = readWriterRecord(stateDir);

    await lease.release();
    expect(record).toBeNull();
  });

  it('returns null when writer.json is missing', async () => {
    const stateDir = tmpStateDir();
    const lease = createFileWriterLease({ stateDir, identity: IDENTITY });
    await lease.tryAcquire();
    rmSync(join(stateDir, WRITER_RECORD_FILE));

    const record = readWriterRecord(stateDir);

    await lease.release();
    expect(record).toBeNull();
  });

  it('returns null when writer.json parses but does not have the record shape', async () => {
    const stateDir = tmpStateDir();
    const lease = createFileWriterLease({ stateDir, identity: IDENTITY });
    await lease.tryAcquire();
    writeFileSync(join(stateDir, WRITER_RECORD_FILE), JSON.stringify({ pid: 'not-a-number' }));

    const record = readWriterRecord(stateDir);

    await lease.release();
    expect(record).toBeNull();
  });

  // Measured 2026-10-14 with two real servers: a SIGKILLed writer, and one ended by
  // SIGTERM (lock.ts's signal handler exits before the lease is released), both
  // leave writer.json naming a pid that is no longer the writer.
  it('returns null when writer.json is left behind and no server holds the lease', () => {
    const stateDir = tmpStateDir();
    writeFileSync(join(stateDir, WRITER_RECORD_FILE), JSON.stringify({ pid: 12, ...IDENTITY, started_at: 'x' }));

    expect(readWriterRecord(stateDir)).toBeNull();
  });

  it('returns null when the lock left by a writer that died has gone stale', () => {
    const stateDir = tmpStateDir();
    writeFileSync(join(stateDir, WRITER_RECORD_FILE), JSON.stringify({ pid: 12, ...IDENTITY, started_at: 'x' }));
    writeFileSync(join(stateDir, 'writer'), '');
    mkdirSync(join(stateDir, 'writer.lock'));
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(join(stateDir, 'writer.lock'), longAgo, longAgo);

    expect(readWriterRecord(stateDir)).toBeNull();
  });
});
