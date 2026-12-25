import { describe, expect, it } from 'vitest';
import { differencesIn } from '../compare-engines.mjs';

const call = (name) => ({ from: 'a', to: name });

describe('differencesIn', () => {
  it('finds nothing between equal results, whatever order the fields were written in', () => {
    expect(differencesIn({ edges: [{ from: 'a', to: 'b' }], size: 1 }, { size: 1, edges: [{ to: 'b', from: 'a' }] })).toEqual([]);
  });

  it('takes a field that is undefined for one that is not there', () => {
    expect(differencesIn({ edges: [{ ...call('b'), line: undefined }] }, { edges: [call('b')] })).toEqual([]);
  });

  it('names the rows that only one side has', () => {
    expect(differencesIn({ edges: [call('b'), call('c')] }, { edges: [call('b'), call('d')] })).toEqual([
      { field: 'edges', onlyInA: ['{"from":"a","to":"c"}'], onlyInB: ['{"from":"a","to":"d"}'], reordered: false },
    ]);
  });

  it('counts a row that one side has twice', () => {
    expect(differencesIn({ edges: [call('b'), call('b')] }, { edges: [call('b')] })).toMatchObject([{ onlyInA: ['{"from":"a","to":"b"}'], onlyInB: [] }]);
  });

  it('says so when only the order differs', () => {
    expect(differencesIn({ edges: [call('b'), call('c')] }, { edges: [call('c'), call('b')] })).toEqual([
      { field: 'edges', onlyInA: [], onlyInB: [], reordered: true },
    ]);
  });

  it('compares a field that only one side has', () => {
    expect(differencesIn({}, { edges: [call('b')] })).toMatchObject([{ field: 'edges', onlyInA: [], onlyInB: ['{"from":"a","to":"b"}'] }]);
  });

  it('looks inside a Map and a Set, which JSON writes as {}', () => {
    expect(differencesIn({ names: new Map([['a', new Set([1])]]) }, { names: new Map([['a', new Set([2])]]) })).toHaveLength(1);
  });
});
