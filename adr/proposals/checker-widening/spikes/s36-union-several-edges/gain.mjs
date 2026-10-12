#!/usr/bin/env node
/**
 * Spike s36: what several edges for one call, with guard rule C2, would add to a card.
 *
 *   node gain.mjs <corpus root> <sites.jsonl.gz from s23's union-receivers.mjs> <card.json> <out.json>
 *
 * Reads the corpus, the site records and the card. Writes `<out.json>` only.
 *
 * Everything down to the line of dashes is s23's `narrowing.mjs`, copied so that the rule
 * is the one measured there (that script prints totals and not which site each rule hit).
 * After it: the several-declaration sites are split by whether rule C2 refuses them, and
 * each group's targets are matched to the card's lacking pairs by (file of the call,
 * target), as s23 did. A match by file is close, not exact: two callers in one file calling
 * one target are two pairs and both are counted for one site.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const ts = createRequire(join(REPO, 'package.json'))('typescript');
const [rootArg, sitesPath, cardPath, outPath] = process.argv.slice(2);
if (!rootArg || !sitesPath || !cardPath || !outPath) {
  console.error('usage: gain.mjs <corpus root> <sites.jsonl.gz> <card.json> <out.json>');
  process.exit(2);
}

const sites = new Map();
for (const line of gunzipSync(readFileSync(sitesPath)).toString('utf8').split('\n')) {
  if (line === '') continue;
  const site = JSON.parse(line);
  if (!sites.has(site.at)) sites.set(site.at, site);
}
const several = [...sites.values()].filter((s) => s.every_member_declares_an_indexed_method && s.member_targets.length > 1);

const parsed = new Map();
const sourceOf = (file) => {
  if (!parsed.has(file)) parsed.set(file, ts.createSourceFile(file, readFileSync(join(resolve(rootArg), file), 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return parsed.get(file);
};

/** The property access whose name starts at the site's line and column. */
const accessAt = (sf, line, column) => {
  const position = sf.getPositionOfLineAndCharacter(line - 1, column - 1);
  let found = null;
  const visit = (node) => {
    if (found !== null || position < node.getFullStart() || position >= node.getEnd()) return;
    if (ts.isPropertyAccessExpression(node) && node.name.getStart(sf) === position && ts.isCallExpression(node.parent)) found = node;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
};

const sameText = (a, b, sf) => a.getText(sf).replace(/\s+/g, '') === b.getText(sf).replace(/\s+/g, '');
/** Whether `node` is the receiver or reads through it: `R`, `R.p`, `R.p.q`, `R!`, `(R)`. */
const readsReceiver = (node, receiver, sf) => {
  let current = node;
  for (;;) {
    if (sameText(current, receiver, sf)) return true;
    if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current) || ts.isNonNullExpression(current) || ts.isParenthesizedExpression(current) || ts.isCallExpression(current)) current = current.expression;
    else return false;
  }
};

function rulesAt(site) {
  const sf = sourceOf(site.file);
  const [line, column] = site.at.split(':').slice(-2).map(Number);
  const access = accessAt(sf, line, column);
  if (access === null) return null;
  const receiver = access.expression;
  let fn = access.parent;
  while (fn !== undefined && !(ts.isFunctionLike(fn) && !ts.isArrowFunction(fn)) && !ts.isSourceFile(fn)) fn = fn.parent;
  const callStart = access.parent.getStart(sf);
  const hit = { A: false, B: false, B2: false, C: false, C2: false, D: false };
  const isNullish = (node) => node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined');
  /** A bare mention of R that only asks whether it is there. */
  const isPresenceTest = (node) => {
    let top = node;
    while (ts.isParenthesizedExpression(top.parent) || (ts.isPrefixUnaryExpression(top.parent) && top.parent.operator === ts.SyntaxKind.ExclamationToken)) top = top.parent;
    const parent = top.parent;
    if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isConditionalExpression(parent)) return true;
    if (!ts.isBinaryExpression(parent)) return false;
    const op = parent.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return true;
    const equality = op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken;
    return equality && isNullish(parent.left === top ? parent.right : parent.left);
  };

  /** Whether an expression mentions the receiver the way a guard would. */
  const inCondition = (expression, strict = false) => {
    let found = false;
    const visit = (node) => {
      if (found) return;
      if (strict && sameText(node, receiver, sf) && isPresenceTest(node)) return;
      if (readsReceiver(node, receiver, sf)) found = true;
      else if (ts.isCallExpression(node) && node.arguments.some((a) => readsReceiver(a, receiver, sf))) found = true;
      else ts.forEachChild(node, visit);
    };
    visit(expression);
    return found;
  };

  const visit = (node) => {
    if (node.getStart(sf) >= callStart) return;
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.InstanceOfKeyword && readsReceiver(node.left, receiver, sf)) hit.A = true;
      if (op === ts.SyntaxKind.InKeyword && readsReceiver(node.right, receiver, sf)) hit.A = true;
      if ((op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) && inCondition(node.left)) hit.B = true;
      if ((op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) && inCondition(node.left, true)) hit.B2 = true;
      if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment && sameText(node.left, receiver, sf)) hit.C = true;
    }
    if (ts.isTypeOfExpression(node) && readsReceiver(node.expression, receiver, sf)) hit.A = true;
    if ((ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isSwitchStatement(node) || ts.isDoStatement(node)) && inCondition(node.expression)) hit.B = true;
    if (ts.isConditionalExpression(node) && inCondition(node.condition)) hit.B = true;
    if ((ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isSwitchStatement(node) || ts.isDoStatement(node)) && inCondition(node.expression, true)) hit.B2 = true;
    if (ts.isConditionalExpression(node) && inCondition(node.condition, true)) hit.B2 = true;
    // Any mention before the call: not the name of the declaration itself, and not the receiver of this call.
    if (node !== receiver && sameText(node, receiver, sf) && node.getEnd() <= callStart && !(ts.isParameter(node.parent) && node.parent.name === node) && !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)) {
      if (!(node.kind === ts.SyntaxKind.ThisKeyword && ts.isPropertyAccessExpression(node.parent) && receiver.kind !== ts.SyntaxKind.ThisKeyword)) hit.D = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(fn ?? sf);
  const assigned = hit.C;
  hit.B = hit.B || hit.A;
  hit.B2 = hit.B2 || hit.A;
  hit.C2 = assigned || hit.B2;
  hit.C = hit.C || hit.B;
  hit.D = hit.D || hit.C;
  return hit;
}

const groups = { narrowed: [], same: [], other: [] };
let notFound = 0;
for (const site of several) {
  const hit = rulesAt(site);
  if (hit === null) {
    notFound += 1;
    continue;
  }
  const group = site.against_the_compiler === 'the compiler names fewer' ? 'narrowed' : site.against_the_compiler === 'the same set' ? 'same' : 'other';
  groups[group].push({ site, hit });
}
// ----------------------------------------------------------------------------------------
const card = JSON.parse(readFileSync(cardPath, 'utf8')).items['edge: POTENTIAL_CALL'];
const agree = new Set(card.agree);
const byFileAndTarget = new Map();
for (const pair of card.lacks) {
  if (agree.has(pair)) continue;
  const [from, to] = pair.split(' > ');
  const key = `${from.slice(0, from.indexOf(':'))} > ${to.replace(/@\d+$/, '')}`;
  byFileAndTarget.set(key, [...(byFileAndTarget.get(key) ?? []), pair]);
}
const count = (items, keyOf) => {
  const out = {};
  for (const item of items) out[keyOf(item)] = (out[keyOf(item)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
};
const pairsOf = (entries, targetsOf) => {
  const pairs = new Set();
  for (const { site } of entries) for (const target of targetsOf(site)) for (const pair of byFileAndTarget.get(`${site.file} > ${target}`) ?? []) pairs.add(pair);
  return pairs;
};
const all = [...groups.same, ...groups.narrowed, ...groups.other];
const kept = all.filter((g) => !g.hit.C2);
const refused = all.filter((g) => g.hit.C2);
const keptPairs = pairsOf(kept, (s) => s.member_targets);
const refusedPairs = pairsOf(refused, (s) => s.member_targets);
for (const pair of keptPairs) refusedPairs.delete(pair);
const result = {
  spike: 'checker-widening s36-union-several-edges, gain',
  lacking_pairs_in_the_card: card.lacks.length,
  several_declaration_sites: all.length,
  by_the_compiler: count(all, (g) => g.site.against_the_compiler),
  sites_C2_keeps: kept.length,
  sites_C2_keeps_by_the_compiler: count(kept, (g) => g.site.against_the_compiler),
  sites_C2_keeps_by_how_the_union_is_written: count(kept, (g) => g.site.written),
  sites_C2_keeps_by_what_the_receiver_is: count(kept, (g) => g.site.receiver),
  sites_C2_keeps_by_number_of_targets: count(kept, (g) => String(g.site.member_targets.length)),
  edges_at_sites_C2_keeps: kept.reduce((n, g) => n + g.site.member_targets.length, 0),
  sites_C2_refuses: refused.length,
  lacking_pairs_matched_at_sites_C2_keeps: keptPairs.size,
  lacking_pairs_matched_only_at_sites_C2_refuses: refusedPairs.size,
  kept_sites_the_compiler_does_not_agree_with: kept.filter((g) => g.site.against_the_compiler !== 'the same set').map((g) => `${g.site.at} ${g.site.annotation} | ${g.site.text} | members ${g.site.member_targets.join(', ')} | compiler ${g.site.compiler_targets.join(', ')}`),
  annotations_at_sites_C2_keeps_the_15_most_common: Object.fromEntries(Object.entries(count(kept, (g) => g.site.annotation)).slice(0, 15)),
};
writeFileSync(outPath, `${JSON.stringify(result, null, 1)}\n`);
console.log(JSON.stringify(result, null, 1));
