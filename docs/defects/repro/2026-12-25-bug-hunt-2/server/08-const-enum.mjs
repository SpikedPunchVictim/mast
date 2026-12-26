import { project, withServer, B, strip } from './lib.mjs';
const repo = project({ 'src/color.ts': `export enum Color { Red, Blue }\nexport const LIMIT = 5;\nexport const config = { port: 1 };\nexport namespace NS { export function inner() { return 1; } }\n`, 'src/use.ts': `import { Color, LIMIT, config } from './color.js';\nexport function paint() { return Color.Red + LIMIT + config.port; }\n`, 'src/only.ts': 'export const A_KEY = "k";\n',
 'src/multi.ts': 'export const firstOne = () => 1, secondOne = () => 2;\nexport function callsSecond() { return secondOne(); }\n' });
await withServer({ build: B, repo }, async ({ ask }) => {
  for (const s of ['Color', 'LIMIT', 'config', 'NS', 'secondOne','DoesNotExist']) for (const t of ['mast_signature', 'mast_callers', 'mast_rename_impact']) console.log(t, s, JSON.stringify(strip(await ask(t, { symbol: s }))).slice(0, 700));
  console.log('skeleton', JSON.stringify(strip(await ask('mast_project_skeleton', {}))));
  console.log('exports', JSON.stringify(strip(await ask('mast_exports', { file_path: 'src/color.ts' }))));
});
