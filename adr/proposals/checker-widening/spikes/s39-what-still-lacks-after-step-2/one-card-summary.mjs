#!/usr/bin/env node
/**
 * Spike s39 for checker-widening: lets `s20-what-still-lacks/why-lacking.mjs` read a corpus
 * scored as ONE project (vscode, `src/tsconfig.json`) where it expects the summary and the
 * work dir `s1-cost-yield/run.mjs` leaves for many.
 *
 *   node one-card-summary.mjs <card.json> <cards dir> <summary.json>
 *
 * Reads the card. Writes `<cards dir>/root.json` (the card, unchanged) and the summary,
 * with the fields why-lacking.mjs reads: `projects`, `call_pairs_union`,
 * `lacks_and_agree_by_how_the_call_is_written`. The counts are the card's own, by the
 * same rules run.mjs uses for a union of one. Writes nowhere else.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [cardPath, cardsDir, summaryPath] = process.argv.slice(2);
if (!cardPath || !cardsDir || !summaryPath) {
  console.error('usage: one-card-summary.mjs <card.json> <cards dir> <summary.json>');
  process.exit(2);
}
const card = JSON.parse(readFileSync(cardPath, 'utf8'));
const calls = card.items['edge: POTENTIAL_CALL'];
const agree = new Set(calls.agree);
const written = {};
for (const [name, buckets] of Object.entries(card.breakdowns)) {
  if (!name.startsWith('call written as')) continue;
  written[name] = { agree: buckets.agree.length, lacks: buckets.lacks.filter((key) => !agree.has(key)).length };
}
mkdirSync(cardsDir, { recursive: true });
copyFileSync(cardPath, join(cardsDir, 'root.json'));
const summary = {
  spike: 'checker-widening s39 one-card-summary',
  card: { root: card.meta.root, tsconfig: card.meta.tsconfig, prefix: card.meta.prefix, corpus_hash: card.meta.corpus_hash },
  workspace_src: false,
  call_pairs_union: Object.fromEntries(['agree', 'wrong', 'lacks', 'extra', 'unjudged'].map((b) => [b, calls[b].length])),
  lacks_and_agree_by_how_the_call_is_written: Object.fromEntries(Object.entries(written).sort()),
  projects: [{ project: '', exit: 0 }],
};
writeFileSync(summaryPath, `${JSON.stringify(summary, null, 1)}\n`);
console.log(JSON.stringify({ ...summary, projects: undefined }, null, 1));
