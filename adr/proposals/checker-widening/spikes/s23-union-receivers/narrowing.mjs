#!/usr/bin/env node
/**
 * Spike s23, second part: can a guard that narrows a union receiver be seen in the syntax?
 *
 *   node narrowing.mjs <corpus root> <sites.jsonl.gz from union-receivers.mjs> <out.json>
 *
 *   e.g.  node narrowing.mjs $T/vscode-ref vscode-sites.jsonl.gz vscode-narrowing.json
 *
 * Reads the corpus and the site records. Writes `<out.json>` only. Uses the TypeScript
 * parser alone (no program, no checker): what it sees is what mast's extractor could see.
 *
 * Questions, written before the run:
 *   Q1  Of the sites where the members of the union lead to SEVERAL declarations and the
 *       compiler names FEWER at the call (the receiver was narrowed), how many does each
 *       rule below catch? How many of the edges the compiler does not name would go?
 *   Q2  Of the several-declaration sites where the compiler names the SAME set, how many
 *       does each rule refuse for nothing, and how many edges go with them?
 *
 * The rules, each looking only inside the function the call is in, and only at text
 * BEFORE the call. `R` is the receiver as written (`x`, `this`, `this.f`, `x.f`):
 *   A  `R instanceof …`, `typeof R`, `'k' in R`
 *   B  A, or R (or a property of it, or a call with it as an argument or receiver) inside
 *      the condition of an `if`, `?:`, `while`, `switch`, or an operand of `&&` / `||` / `??`
 *   C  B, or R assigned to (`R = …`)
 *   D  R is mentioned at all before the call, other than in its own declaration
 * Each is wider than the one before. None follows the receiver through another name.
 * Added after the first run showed B refusing 116 of 294 sites the compiler does not narrow:
 *   B2 B, but a test of R for being there (`if (R)`, `!R`, `R && …`, `R === undefined`,
 *      `R == null`) is not a guard: it cannot tell one object member of the union from another
 *   C2 B2, or R assigned to
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
const ts = createRequire(join(REPO, 'package.json'))('typescript');
const [rootArg, sitesPath, outPath] = process.argv.slice(2);
if (!rootArg || !sitesPath || !outPath) {
  console.error('usage: narrowing.mjs <corpus root> <sites.jsonl.gz> <out.json>');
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
const unnamed = (site) => site.member_targets.filter((t) => !site.compiler_targets.includes(t)).length;
const result = { spike: 'checker-widening s23-union-receivers, narrowing', ran_at: new Date().toISOString(), several_declaration_sites: several.length, sites_not_found_again_in_the_syntax: notFound, rules: {} };
for (const rule of ['A', 'B2', 'C2', 'B', 'C', 'D']) {
  const caught = groups.narrowed.filter((g) => g.hit[rule]);
  const refused = groups.same.filter((g) => g.hit[rule]);
  result.rules[rule] = {
    narrowed_sites: groups.narrowed.length,
    narrowed_sites_caught: caught.length,
    edges_the_compiler_does_not_name: groups.narrowed.reduce((n, g) => n + unnamed(g.site), 0),
    of_those_edges_avoided: caught.reduce((n, g) => n + unnamed(g.site), 0),
    edges_the_compiler_names_lost_at_caught_sites: caught.reduce((n, g) => n + g.site.compiler_targets.length, 0),
    same_set_sites: groups.same.length,
    same_set_sites_refused_for_nothing: refused.length,
    same_set_edges: groups.same.reduce((n, g) => n + g.site.member_targets.length, 0),
    same_set_edges_lost: refused.reduce((n, g) => n + g.site.member_targets.length, 0),
  };
}
result.narrowed_sites_rule_C2_misses = groups.narrowed.filter((g) => !g.hit.C2).map((g) => `${g.site.at} ${g.site.annotation} | ${g.site.text}`);
result.narrowed_sites_no_rule_catches = groups.narrowed.filter((g) => !g.hit.D).map((g) => `${g.site.at} ${g.site.annotation} | ${g.site.text}`);
result.narrowed_sites_only_rule_D_catches = groups.narrowed.filter((g) => g.hit.D && !g.hit.C).map((g) => `${g.site.at} ${g.site.annotation} | ${g.site.text}`);
writeFileSync(outPath, `${JSON.stringify(result, null, 1)}\n`);
console.log(JSON.stringify({ ...result, narrowed_sites_no_rule_catches: result.narrowed_sites_no_rule_catches.length, narrowed_sites_only_rule_D_catches: result.narrowed_sites_only_rule_D_catches.length }, null, 1));
