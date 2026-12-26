// The body of an unnamed default export (and of `export =`) is in no chunk.
import { project, mast, ask, show } from './lib.mjs';
const cases={
 'fn.ts':"import { charge } from './pay';\nexport default async function (req: any) {\n  const zebraTotal = req.total;\n  if (zebraTotal > 1) return charge(zebraTotal);\n}\n",
 'arrow.ts':"import { charge } from './pay';\nexport default async (req: any) => {\n  const zebraTotal = req.total;\n  return charge(zebraTotal);\n};\n",
 'object.ts':"import { charge } from './pay';\nexport default {\n  name: 'zebraTotal',\n  setup(req: any) { return charge(req.zebraTotal); },\n};\n",
 'cls.ts':"import { charge } from './pay';\nexport default class {\n  run(zebraTotal: number) { return charge(zebraTotal); }\n}\n",
 'call.ts':"import { charge } from './pay';\ndeclare const define: any;\nexport default define({ handler: (zebraTotal: number) => charge(zebraTotal) });\n",
 'eq.ts':"import { charge } from './pay';\nexport = { run(zebraTotal: number) { return charge(zebraTotal); } };\n",
 'named.ts':"import { charge } from './pay';\nexport default function named(zebraTotal: number) { return charge(zebraTotal); }\n",
};
const r=project({'pay.ts':'export function charge(n: number) { return n }\n',...cases});
show('index',mast(r,'index'));
const s=ask(r,'mast_search',{query:'zebraTotal',limit:50}); show('search zebraTotal: files found',JSON.stringify((s.results??[]).map(x=>x.file_path)));
const c=ask(r,'mast_callers',{symbol:'charge'}); show('callers of charge',JSON.stringify({verified:c.verified_callers.map(x=>x.file_path+':'+x.line+' '+x.caller_symbol),potential:c.potential_matches.map(x=>x.file_path)}));
for(const f of Object.keys(cases)) console.log(f.padEnd(10),'exports',JSON.stringify(ask(r,'mast_exports',{file_path:f})));
