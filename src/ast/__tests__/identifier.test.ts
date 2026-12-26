import { describe, expect, it } from 'vitest';
import { identifiersIn, isIdentifier } from '../identifier.js';

describe('identifiersIn', () => {
  it.each([
    ['const größe = текст(価格);', ['const', 'größe', 'текст', '価格']],
    ['id + $a + b$ + _c', ['id', '$a', 'b$', '_c']],
    ['0x1f + 1e3', []],
    ['a.b?.c', ['a', 'b', 'c']],
  ])('finds the names in %s', (text, names) => {
    expect(identifiersIn(text)).toEqual(names);
  });
});

describe('isIdentifier', () => {
  it.each([['größe', true], ['$', true], ['a.b', false], ['1a', false], ['', false]])('of %s is %s', (text, expected) => {
    expect(isIdentifier(text)).toBe(expected);
  });
});
