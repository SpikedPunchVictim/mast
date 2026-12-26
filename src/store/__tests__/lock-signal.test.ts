// SIGTERM/SIGINT while a process holds the structure lock (D246). Kept in its own
// file because the signal handler is process-wide and installs once per module
// instance: each test loads a fresh copy of lock.ts, and listeners added during a
// test are removed afterwards so one test's handler cannot answer another's signal.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const OPTS = { maxRetries: 3, retryIntervalMs: 20 } as const;

/** Thrown by the mocked process.exit so a test can see the exit without ending the worker. */
class ExitStub extends Error {}

let dir: string;
let listenersBefore: { SIGTERM: NodeJS.SignalsListener[]; SIGINT: NodeJS.SignalsListener[] };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mast-lock-signal-'));
  const { initLockMarkers } = await import('../lock.js');
  initLockMarkers(dir);
  listenersBefore = { SIGTERM: process.listeners('SIGTERM'), SIGINT: process.listeners('SIGINT') };
});

afterEach(() => {
  for (const listener of process.listeners('SIGTERM')) {
    if (!listenersBefore.SIGTERM.includes(listener)) process.removeListener('SIGTERM', listener);
  }
  for (const listener of process.listeners('SIGINT')) {
    if (!listenersBefore.SIGINT.includes(listener)) process.removeListener('SIGINT', listener);
  }
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Emits `signal` in-process while `withLock` holds the lock, and reports what
 * happened. `owner` says whether another part of the process owns shutdown.
 * `process.emit` runs the registered listeners without sending a real signal.
 */
async function signalWhileHeld(signal: 'SIGTERM' | 'SIGINT', owner: boolean): Promise<{
  readonly exitCodes: ReadonlyArray<Parameters<typeof process.exit>[0]>;
  readonly lockHeldAtSignal: boolean;
}> {
  // A cached module keeps its installed-once handler, which the afterEach has removed.
  vi.resetModules();
  const { withLock, deferSignalExitToOwner } = await import('../lock.js');
  const exit = vi.spyOn(process, 'exit').mockImplementation((): never => { throw new ExitStub(); });
  let lockHeldAtSignal = false;
  try {
    await withLock(dir, 'structure', OPTS, async () => {
      if (owner) deferSignalExitToOwner();
      try {
        process.emit(signal);
      } catch (err) {
        if (!(err instanceof ExitStub)) throw err;
      }
      lockHeldAtSignal = existsSync(join(dir, 'structure.lock'));
    });
  } catch {
    // In the no-owner case the handler removed the lock directory, so withLock's
    // own release fails. That process was being ended at this point anyway.
  }
  return { exitCodes: exit.mock.calls.map(([code]) => code), lockHeldAtSignal };
}

describe('signal shutdown when another owner ends the process (D246)', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'on %s, neither exits nor removes the held lock directory',
    async (signal) => {
      const result = await signalWhileHeld(signal, true);

      expect(result).toEqual({ exitCodes: [], lockHeldAtSignal: true });
    },
  );
});

describe('a second signal when another owner ends the process (D259)', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'on a second %s, still neither exits nor removes the held lock directory',
    async (signal) => {
      vi.resetModules();
      const { withLock, deferSignalExitToOwner } = await import('../lock.js');
      const exit = vi.spyOn(process, 'exit').mockImplementation((): never => { throw new ExitStub(); });
      let lockHeldAfterSecond = false;

      await withLock(dir, 'structure', OPTS, async () => {
        deferSignalExitToOwner();
        // Stands in for serve's persistent `process.on` listener (D259). Without
        // it, the second emit reaches only signal-exit, which re-raises the
        // signal and kills this worker, as the live server did before the fix.
        process.on(signal, () => {});
        process.emit(signal);
        process.emit(signal);
        lockHeldAfterSecond = existsSync(join(dir, 'structure.lock'));
      });

      expect({ exitCodes: exit.mock.calls.map(([code]) => code), lockHeldAfterSecond })
        .toEqual({ exitCodes: [], lockHeldAfterSecond: true });
    },
  );
});

describe('signal shutdown with no other owner (D246, existing behaviour)', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'on %s, removes the held lock directory and exits 1',
    async (signal) => {
      const result = await signalWhileHeld(signal, false);

      expect(result).toEqual({ exitCodes: [1], lockHeldAtSignal: false });
    },
  );
});

// D290. The handler used to remove every directory in the registry, trusting a
// lock this process may no longer hold. `release()` had already learned otherwise
// (D274/D275): after a stale take-over the marker names the successor, and
// releasing on that evidence removes the successor's directory. A signal is the
// same evidence with a worse outcome — two processes then write believing they
// are exclusive.
describe('signal shutdown after another process has taken the lock (D290)', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'on %s, leaves a lock directory whose marker names another process',
    async (signal) => {
      vi.resetModules();
      const { withLock } = await import('../lock.js');
      const exit = vi.spyOn(process, 'exit').mockImplementation((): never => { throw new ExitStub(); });
      let lockHeldAtSignal = false;

      await withLock(dir, 'structure', OPTS, async () => {
        // What a stale take-over by a successor leaves behind: the marker names
        // the process that holds the lock now, not the one being signalled.
        writeFileSync(join(dir, 'structure'), String(process.pid + 1));
        try {
          process.emit(signal);
        } catch (err) {
          if (!(err instanceof ExitStub)) throw err;
        }
        lockHeldAtSignal = existsSync(join(dir, 'structure.lock'));
      });

      expect({ exitCodes: exit.mock.calls.map(([code]) => code), lockHeldAtSignal })
        .toEqual({ exitCodes: [1], lockHeldAtSignal: true });
    },
  );
});
