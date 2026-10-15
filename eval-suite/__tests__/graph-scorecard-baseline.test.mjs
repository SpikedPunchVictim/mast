import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASELINES = join(dirname(fileURLToPath(import.meta.url)), '..', 'baselines');
const SHARED_ITEM = 'symbol: one key, more than one row';
const BUCKETS = ['agree', 'wrong', 'lacks', 'extra', 'unjudged'];

/** The shapes scorecard: the one committed baseline whose corpus holds repeated-key rows. */
const shapes = JSON.parse(readFileSync(join(BASELINES, 'shapes.json'), 'utf8'));

/** Every key of every `edge:` item of a card, with the item and bucket it sits in. */
function edgeKeys(card) {
  const keys = [];
  for (const [item, buckets] of Object.entries(card.items)) {
    if (!item.startsWith('edge:')) continue;
    for (const bucket of BUCKETS) for (const key of buckets[bucket] ?? []) keys.push({ item, bucket, key });
  }
  return keys;
}

/**
 * `GRAPH-SCORECARD.md` said a name more than one row declares is `unjudged`, "and so is
 * every edge with one at either end". An edge is not: its ends carry the declaration's line
 * (`path:name@line`, D121), so the rows are judged apart. The sentence had never been
 * checked against a run that had such a key (D231); these tests are that check. They are a
 * guard on the scorecard's output, not a reproduction of the defect, which was in the prose.
 */
describe('a name more than one row declares, in the shapes scorecard', () => {
  const shared = shapes.items[SHARED_ITEM].unjudged;
  const edges = edgeKeys(shapes);

  // Without this, every assertion below passes on an item that lists nothing and a card
  // that holds no edge, which is the way a check of this shape reads as green (D232).
  it('is listed, and the card has edges to look at', () => {
    expect(shared).toContain('packages/same-name-rows/src/a.ts:Handler');
    expect(edges.length).toBeGreaterThan(0);
  });

  it('is unjudged in the item that compares names, having no other bucket', () => {
    const item = shapes.items[SHARED_ITEM];

    expect({ agree: item.agree, wrong: item.wrong, lacks: item.lacks, extra: item.extra }).toEqual({
      agree: [], wrong: [], lacks: [], extra: [],
    });
    expect(item.unjudged).toEqual(shared);
  });

  it('names an edge end by its line, never by the bare name it shares', () => {
    const bare = edges.filter((e) => e.key.split(' > ').some((part) => shared.includes(part)));

    expect(bare).toEqual([]);
  });

  it('has its edges judged, not left unjudged beside the name', () => {
    const judged = edges.filter((e) => e.bucket === 'agree' && shared.some((key) => e.key.includes(`${key}@`)));

    expect(judged.length).toBeGreaterThan(0);
  });
});
