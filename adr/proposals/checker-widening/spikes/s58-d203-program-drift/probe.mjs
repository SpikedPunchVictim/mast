import { createRequire } from 'node:module';
import { dirname, resolve, relative } from 'node:path';
const require = createRequire(process.argv[2]);
const ts = require('typescript');
const root = resolve(process.argv[3]);
const cfg = resolve(root, process.argv[4]);
const read = ts.readConfigFile(cfg, ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(cfg));
const p = ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true } });
const out = {};
for (const sf of p.getSourceFiles()) {
  const r = relative(root, sf.fileName);
  const k = r.startsWith('..') ? (sf.fileName.match(/^(.*?node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1] ?? sf.fileName.replace(/\/[^/]*$/, '')) : 'inside';
  out[k] = (out[k] ?? 0) + 1;
}
console.log(p.getSourceFiles().length, JSON.stringify(out, null, 1), JSON.stringify({types: parsed.options.types, typeRoots: parsed.options.typeRoots, lib: parsed.options.lib, target: parsed.options.target}));
const outside = p.getSourceFiles().map(s=>s.fileName).filter(f=>relative(root,f).startsWith('..'));
const g = {}; for (const f of outside) { const k=f.replace(/^.*\/node_modules\//,'NM/').split('/').slice(0,3).join('/'); g[k]=(g[k]??0)+1; }
console.log(JSON.stringify(g));
