import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mutate, verdictOf } from '../mutants.mjs';
import { readTime } from '../workbench.mjs';

const SUITE = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('verdictOf', () => {
  it.each([
    { name: 'a run with a failed test', report: { numTotalTests: 3, numFailedTests: 1 }, verdict: 'caught' },
    { name: 'a run whose tests all pass', report: { numTotalTests: 3, numFailedTests: 0 }, verdict: 'survived' },
    { name: 'a run that found no tests', report: { numTotalTests: 0, numFailedTests: 0 }, verdict: 'did not run' },
    { name: 'a run that wrote no report', report: undefined, verdict: 'did not run' },
  ])('calls $name "$verdict"', ({ report, verdict }) => {
    expect(verdictOf(report)).toBe(verdict);
  });
});

describe('mutate', () => {
  it('puts the new text in as it is, `$&` included', () => {
    expect(mutate('a b c', { name: 'x', file: 'f', from: 'b', to: '$&' })).toBe('a $& c');
  });

  it.each(['', 'b b'])('refuses a text that is not there exactly once: "%s"', (text) => {
    expect(() => mutate(text, { name: 'x', file: 'f', from: 'b', to: 'c' })).toThrow('not once');
  });
});

/** A mutant whose text has moved on is found here, and not months later when somebody runs it. */
describe('the mutations on file', () => {
  const all = readdirSync(join(SUITE, 'mutations')).flatMap((file) =>
    JSON.parse(readFileSync(join(SUITE, 'mutations', file), 'utf8')).mutants.map((mutant) => ({ ...mutant, list: file })));

  it.each(all)('$list: "$name" still applies', (mutant) => {
    const text = readFileSync(join(SUITE, '..', mutant.file), 'utf8');

    expect(mutate(text, mutant)).not.toBe(text);
  });
});

describe('readTime', () => {
  it('reads what macOS writes', () => {
    const text = '        3.59 real         4.10 user         0.90 sys\n           536870912  maximum resident set size\n';

    expect(readTime(text, 'darwin')).toEqual({ cpuMs: 5000, peakMb: 512 });
  });

  it('reads what GNU time writes', () => {
    const text = '\tUser time (seconds): 4.10\n\tSystem time (seconds): 0.90\n\tMaximum resident set size (kbytes): 524288\n';

    expect(readTime(text, 'linux')).toEqual({ cpuMs: 5000, peakMb: 512 });
  });
});
