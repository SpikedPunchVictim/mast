import { project, withServer, B } from './lib.mjs';
const repo = project({
 'src/widget.ts': `export default {\n  name: 'zebraWidget',\n  setup() { return computeZebra(); },\n};\n`,
 'src/handler.ts': `import { db } from './db.js';\nexport default async function (req: Request) {\n  return db.lookupQuokka(req);\n}\n`,
 'src/mw.ts': `export default (opts: unknown) => {\n  return mangroveSetup(opts);\n};\n`,
 'src/klass.ts': `export default class {\n  ocelotMethod() { return 1; }\n}\n`,
 'src/routes.ts': `const app = make();\napp.get('/pelican', () => servePelican());\nexport function named() {}\n`,
 'src/db.ts': `export const db = { lookupQuokka(x: unknown) { return x; } };\n`, 'src/index.ts': `export * from './db.js';\n` });
await withServer({ build: process.env.B2 ?? B, repo }, async ({ ask }) => {
  for (const q of ['zebraWidget', 'computeZebra', 'lookupQuokka', 'mangroveSetup', 'ocelotMethod', 'servePelican', 'handler', 'widget']) { const r = await ask('mast_search', { query: q }); console.log(q, '=>', r.body.results.map((x) => x.file_path + ':' + x.symbol_name), JSON.stringify({ ...r.body, results: undefined, _stats: undefined })); }
  console.log(JSON.stringify((await ask('mast_project_skeleton', {})).body.files)); console.log(JSON.stringify((await ask('mast_status', {})).body).slice(0, 700));
});
