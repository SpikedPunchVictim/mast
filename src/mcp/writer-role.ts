import type { WriterLease } from '../store/writer-lease.js';

/**
 * What the writer role needs from the server it governs. The hooks are how
 * `serve()` plugs in its startup reindex and watcher without this module
 * importing either: the role decides when, the server decides what.
 */
export interface WriterRoleOptions {
  readonly lease: WriterLease;
  /** Milliseconds between attempts while another server holds the lease (ADR 021 decision 3). */
  readonly retryMs: number;
  /**
   * Runs when this server becomes the writer. `'startup'` when it held the
   * lease as it started, `'takeover'` when a later poll got it. A takeover
   * runs after the writer was away, so the server catches up on what it did
   * not watch before its watcher starts. Its rejection is reported, not thrown.
   */
  readonly onWriterStart: (source: 'startup' | 'takeover') => Promise<void> | void;
  /** Runs when the lease this server held is taken away. The server stops its writer work here. */
  readonly onWriterStop: () => void;
  /** Reports a failed attempt. Polling continues after it. */
  readonly warn: (message: string) => void;
  /**
   * `true` for a server that does not watch (`--no-watch`, a worktree). It
   * polls until it has held the lease once, and its first hold runs the
   * startup work, not a takeover. After that it never polls and never
   * re-acquires: a lost lease stops its writer work and is not waited for.
   *
   * Why it polls at all: a lone non-watching server must still run its startup
   * reindex when a killed writer's `writer.lock` is fresh (D258). Why it stops
   * after one hold: a lease it kept would stop every watching server from ever
   * watching (ADR 021, decision 8).
   */
  readonly acquireOnce?: boolean;
}

/**
 * The writer role of one server. Holds the lease for as long as the server
 * runs, or polls for it while another server writes. Never rejects: every
 * failure is reported through `warn`, because a role that threw would end the
 * server's writing without anyone seeing why.
 */
export interface WriterRole {
  /** Tries the lease once. Starts the writer work if it is free, otherwise polls for it. */
  start(): Promise<void>;
  /** Stops polling and refuses any later acquisition. Does not release the lease. */
  stop(): void;
  /** Releases the lease if this server holds it. Quitting is never blocked by it. */
  release(): Promise<void>;
}

class WriterRoleController implements WriterRole {
  private readonly options: WriterRoleOptions;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private held = false;
  /** True while a poll's attempt is awaiting the lease, so a slow attempt is not overlapped. */
  private attempting = false;

  constructor(options: WriterRoleOptions) {
    this.options = options;
    options.lease.onLost(() => { this.handleLost(); });
  }

  async start(): Promise<void> {
    if (await this.attempt()) {
      this.held = true;
      await this.notifyStart('startup');
      return;
    }
    this.startPolling();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
  }

  async release(): Promise<void> {
    this.stop();
    if (!this.held) return;
    await this.relinquish();
  }

  private startPolling(): void {
    if (this.stopped || this.timer !== null) return;
    this.timer = setInterval(() => { void this.poll(); }, this.options.retryMs);
    // A waiting server must never be what keeps the process alive. Its stdio
    // transport does that, and the lease is what the process gives up at exit.
    this.timer.unref();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private async poll(): Promise<void> {
    if (this.stopped || this.held || this.attempting) return;
    this.attempting = true;
    const acquired = await this.attempt();
    this.attempting = false;
    if (!acquired) return;
    if (this.stopped) {
      // stop() ran while the attempt was in flight. Shutdown has begun, so the
      // lease this attempt took is given back rather than kept for writing.
      await this.relinquish();
      return;
    }
    this.held = true;
    this.clearTimer();
    // A non-watching server's first hold is its startup work (ADR 021, decision 8).
    await this.notifyStart(this.options.acquireOnce === true ? 'startup' : 'takeover');
  }

  /** One attempt. A failure is reported and read as "not acquired", so polling carries on. */
  private async attempt(): Promise<boolean> {
    try {
      return await this.options.lease.tryAcquire();
    } catch (err) {
      this.options.warn(`[mast] writer lease: attempt failed, will try again: ${String(err)}`);
      return false;
    }
  }

  private async notifyStart(source: 'startup' | 'takeover'): Promise<void> {
    try {
      await this.options.onWriterStart(source);
    } catch (err) {
      this.options.warn(`[mast] writer: starting the ${source} writer work failed: ${String(err)}`);
    }
  }

  private async relinquish(): Promise<void> {
    this.held = false;
    try {
      await this.options.lease.release();
    } catch (err) {
      this.options.warn(`[mast] writer lease: release failed: ${String(err)}`);
    }
  }

  private handleLost(): void {
    if (!this.held) return;
    this.held = false;
    this.options.onWriterStop();
    if (this.options.acquireOnce === true) {
      // Its one hold is gone and it does not watch, so it does not wait for the
      // lease again. stop() also refuses any later acquisition.
      this.stop();
      return;
    }
    this.startPolling();
  }
}

/** Creates the writer role for one server. See {@link WriterRole}. */
export function createWriterRole(options: WriterRoleOptions): WriterRole {
  return new WriterRoleController(options);
}
