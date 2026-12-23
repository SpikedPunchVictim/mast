import { describe, expect, it } from 'vitest';
import { createTurns } from '../turns.js';

const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open };
}

describe('work somebody waits for and work nobody waits for', () => {
  it('holds back what nobody waits for until the last awaited work is done', async () => {
    const turns = createTurns();
    const [first, second] = [gate(), gate()];
    const log: string[] = [];
    const awaited = [turns.awaited(() => first.opened), turns.awaited(() => second.opened)];
    const spare = turns.spare(async () => { log.push('spare'); });

    first.open();
    await awaited[0];
    await settle();
    expect(log).toEqual([]);

    second.open();
    await spare;
    expect(log).toEqual(['spare']);
  });

  it('does one piece of spare work at a time', async () => {
    const turns = createTurns();
    const first = gate();
    const log: string[] = [];
    const a = turns.spare(async () => { log.push('a'); await first.opened; });
    const b = turns.spare(async () => { log.push('b'); });

    await settle();
    expect(log).toEqual(['a']);

    first.open();
    await Promise.all([a, b]);
    expect(log).toEqual(['a', 'b']);
  });

  it('never holds back awaited work', async () => {
    const turns = createTurns();
    const first = gate();
    const spare = turns.spare(() => first.opened);
    await settle();

    expect(await turns.awaited(async () => 'done')).toBe('done');

    first.open();
    await spare;
  });

  it('asks spare work under way to stop when awaited work begins, and the next one only then', async () => {
    const turns = createTurns();
    const first = gate();
    const signals: AbortSignal[] = [];
    const spare = turns.spare((giveWay) => { signals.push(giveWay); return first.opened; });
    await settle();
    expect(signals[0]?.aborted).toBe(false);

    await turns.awaited(async () => 'done');
    first.open();
    await spare;
    await turns.spare(async (giveWay) => { signals.push(giveWay); });

    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  });

  it('goes on after either kind of work fails', async () => {
    const turns = createTurns();

    await expect(turns.awaited(() => Promise.reject(new Error('awaited')))).rejects.toThrow('awaited');
    await expect(turns.spare(() => Promise.reject(new Error('spare')))).rejects.toThrow('spare');

    expect(await turns.spare(async () => 'next')).toBe('next');
  });

  it('lets work under way pause until no awaited work is left', async () => {
    const turns = createTurns();
    const question = gate();
    const asked = turns.awaited(() => question.opened);
    let resumed = false;
    const pause = turns.quiet().then(() => { resumed = true; });

    await settle();
    expect(resumed).toBe(false);

    question.open();
    await Promise.all([asked, pause]);
    expect(resumed).toBe(true);
  });
});
