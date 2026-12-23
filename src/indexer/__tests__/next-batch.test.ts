import { describe, expect, it } from 'vitest';
import { nextBatch } from '../edge-repair.js';

const names = (count: number, prefix = 'f'): string[] => Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(2, '0')}`);

describe('the files a repair takes up next', () => {
  it('are sixteen, by path, when their sizes are not given', () => {
    expect(nextBatch(names(20).reverse(), undefined, undefined)).toEqual(names(16));
  });

  it('are those asked for before the rest', () => {
    expect(nextBatch(names(20), new Set(['f19']), undefined)[0]).toBe('f19');
  });

  it('are the smallest first, and no more than can be parsed quickly', () => {
    const sizes = new Map(names(20).map((path, i) => [path, (20 - i) * 20_000]));

    expect(nextBatch(names(20), undefined, (path) => sizes.get(path) ?? 0)).toEqual(['f19', 'f18', 'f17', 'f16']);
  });

  it('are at least one, however large', () => {
    expect(nextBatch(names(20), undefined, () => 5_000_000)).toHaveLength(1);
  });

  it('are all of those asked for when one batch holds them, however large, so that the answer is whole', () => {
    const asked = new Set(names(3, 'big'));

    expect(nextBatch([...names(20), ...asked], asked, (path) => (asked.has(path) ? 5_000_000 : 1))).toEqual([...asked]);
  });
});
