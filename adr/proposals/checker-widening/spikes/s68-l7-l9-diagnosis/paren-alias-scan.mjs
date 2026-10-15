#!/usr/bin/env node
// s68: list type aliases whose value is a parenthesized type that contains a union (the form fed to the extractor as
// parenthesized_type -> union_type). node paren-alias-scan.mjs <root> <mast repo root>
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const [, , root, repo] = process.argv; const ts = createRequire(path.join(repo, 'package.json'))('typescript');
const skip = new Set(['node_modules', '.git', 'out', '.build']); const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (skip.has(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } })(root);
const hits = [];
for (const f of files) { const t = fs.readFileSync(f, 'utf8'); if (!/type\s+\w+(<[^=]*>)?\s*=\s*\(/.test(t)) continue;
  const s = ts.createSourceFile(f, t, ts.ScriptTarget.Latest, true);
  const hasUnion = (n) => ts.isUnionTypeNode(n) ? true : ts.isParenthesizedTypeNode(n) ? hasUnion(n.type) : false;
  ts.forEachChild(s, function v(n) { if (ts.isTypeAliasDeclaration(n) && ts.isParenthesizedTypeNode(n.type) && hasUnion(n.type)) hits.push({ file: path.relative(root, f), name: n.name.text, members: (function m(x) { return ts.isParenthesizedTypeNode(x) ? m(x.type) : x.types.length; })(n.type), exported: !!n.modifiers?.some((q) => q.kind === ts.SyntaxKind.ExportKeyword) }); ts.forEachChild(n, v); }); }
console.log(JSON.stringify(hits, null, 0).replace(/\},/g, '},\n'));
console.log('aliases:', hits.length);
