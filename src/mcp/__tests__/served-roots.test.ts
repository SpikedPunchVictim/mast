import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveConfig, type ResolvedConfig } from '../../store/config.js';
import { createServedRoots } from '../served-roots.js';

describe('the checkouts a server keeps open', () => {
  let base: string;
  const opened: string[] = [];
  const closed: string[] = [];
  /** The checkouts whose index file is still the one that was opened. */
  let isOnDisk = true;

  beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'mast-served-')); });
  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
    opened.length = 0;
    closed.length = 0;
    isOnDisk = true;
  });

  const configOf = (name: string): ResolvedConfig => {
    const root = mkdtempSync(join(base, `${name}-`));
    return resolveConfig({ projectRoot: root });
  };
  const roots = (max: number): ReturnType<typeof createServedRoots> => createServedRoots((config) => {
    opened.push(config.resolved_project_root);
    const isFirst = opened.length === 1;
    return Promise.resolve({
      tools: new Map(),
      beforeQuery: () => Promise.resolve(true),
      prepare: () => Promise.resolve(),
      isOnDisk: () => !isFirst || isOnDisk,
      close: () => { closed.push(config.resolved_project_root); return Promise.resolve(); },
    });
  }, max);
  const nothing = (): Promise<void> => Promise.resolve();

  it('closes the one asked about longest ago when there are too many', async () => {
    const served = roots(2);
    const [a, b, c] = [configOf('a'), configOf('b'), configOf('c')];
    await served.use(a, nothing);
    await served.use(b, nothing);
    await served.use(a, nothing);

    await served.use(c, nothing);

    expect(closed).toEqual([b.resolved_project_root]);
    expect(opened).toHaveLength(3);
  });

  it('opens one again whose index file is gone, and closes the old one once its last question is answered', async () => {
    const served = roots(5);
    const a = configOf('a');

    await served.use(a, async () => {
      isOnDisk = false;
      await served.use(a, nothing);
      expect(opened).toHaveLength(2);
      expect(closed).toEqual([]);
    });
    expect(closed).toHaveLength(1);

    await served.use(a, nothing);
    expect(opened).toHaveLength(2);
    expect(closed).toHaveLength(1);
  });

  it('never closes one that is answering', async () => {
    const served = roots(1);
    const [a, b] = [configOf('a'), configOf('b')];

    await served.use(a, async () => {
      await served.use(b, nothing);
      expect(closed).not.toContain(a.resolved_project_root);
    });
  });

  it('closes one whose directory is gone', async () => {
    const served = roots(5);
    const [a, b] = [configOf('a'), configOf('b')];
    await served.use(a, nothing);
    rmSync(a.resolved_project_root, { recursive: true });

    await served.use(b, nothing);

    expect(closed).toEqual([a.resolved_project_root]);
  });

  it('tries again to open one that failed', async () => {
    let attempts = 0;
    const served = createServedRoots(() => { attempts++; return Promise.reject(new Error('busy')); });
    const a = configOf('a');

    await expect(served.use(a, nothing)).rejects.toThrow('busy');
    await expect(served.use(a, nothing)).rejects.toThrow('busy');

    expect(attempts).toBe(2);
  });

  it('answers without waiting for another to close, and opens that one again only once it has', async () => {
    let finishClosing: () => void = () => {};
    const log: string[] = [];
    const [a, b] = [configOf('a'), configOf('b')];
    const served = createServedRoots((config) => {
      const name = config === a ? 'a' : 'b';
      log.push(`open ${name}`);
      return Promise.resolve({
        tools: new Map(),
        beforeQuery: () => Promise.resolve(true),
        prepare: () => Promise.resolve(),
        isOnDisk: () => true,
        close: () => new Promise<void>((resolve) => { finishClosing = () => { log.push(`closed ${name}`); resolve(); }; }),
      });
    }, 1);
    await served.use(a, nothing);

    await served.use(b, nothing);
    const again = served.use(a, nothing);
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(log).toEqual(['open a', 'open b']);

    finishClosing();
    await again;
    expect(log).toEqual(['open a', 'open b', 'closed a', 'open a']);
  });

  it('closes one it only visited, and none that was asked about, however many are open', async () => {
    const served = roots(1);
    const [asked, visited] = [configOf('asked'), configOf('visited')];
    await served.use(asked, nothing);

    await served.visit(visited, nothing);

    expect(closed).toEqual([visited.resolved_project_root]);
    expect(served.openCount()).toBe(1);
  });

  it('keeps one that a question used while it was visited', async () => {
    const served = roots(2);
    const a = configOf('a');

    await served.visit(a, () => served.use(a, nothing));

    expect(closed).toEqual([]);
  });
});
