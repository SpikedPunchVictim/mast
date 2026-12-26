// `mast index --checker` (src/graph/ts-projects.ts, NativeProjectHandle.classify).
// (a) WRONG: a method and a function of one name within three lines of each other are taken for one another.
// (b) LOST: only the first call of a name in a function is asked about; its answer removes the function from both lists.
// (c) LOST: `f!()`, `(f as T)()`, `(0, f)()`, a bare `@dec`, `<View />`, and a function passed as a value are "not a call site".
// (d) LOST: a name destructured from `await import()` is "a different declaration".
import { project, mast, ask, show } from './lib.mjs';
const tsconfig=JSON.stringify({compilerOptions:{strict:true,target:'es2022',module:'nodenext',moduleResolution:'nodenext',jsx:'preserve'},include:['src']});
const files={'tsconfig.json':tsconfig,'package.json':'{"type":"module"}',
'src/parser.ts':`export function parse(text: string): string { return text; }

export class Parser {
  parse(text: string): number { return text.length; }
}
export function table(): { p: Parser } { return { p: new Parser() }; }
`,
'src/a.ts':`import { table } from './parser.js';
export function usesTheMethod() {
  const { p } = table();
  return p.parse('x');
}
`,
'src/save.ts':'export function save() { return 1; }\n\n\n\n\n\n\nexport function plain() { return 1; }\n\n\n\n\n\n\nexport function View() { return null; }\n\n\n\n\n\n\nexport function lazy() { return 1; }\n\n\n\n\n\n\nexport function dec(_t: unknown, _c: unknown) {}\n',
'src/b.ts':`import { save } from './save.js';
export function savesBoth(cache: { save(): void }) {
  cache.save();
  return save!();
}
`,
'src/c.tsx':"import { plain, View, dec } from './save.js';\n\n\n\n\n\n\n\nexport function bang() { return plain!(); }\n\n\n\n\n\n\n\nexport function cast() { return (plain as () => number)(); }\n\n\n\n\n\n\n\nexport function page() { return <View />; }\n\n\n\n\n\n\n\nexport function passed() { return [1].map(plain); }\n\n\n\n\n\n\n\n@dec\nexport class Decorated { @dec field = 1; }\n",
'src/d.ts':`export async function loads() {
  const { lazy } = await import('./save.js');
  return lazy();
}
`,
};
for (const flag of [[],['--checker']]) {
  const r=project(files); show('index '+flag,mast(r,'index',...flag));
  for (const [symbol,file_path] of [['parse','src/parser.ts'],['save','src/save.ts'],['plain','src/save.ts'],['View','src/save.ts'],['dec','src/save.ts'],['lazy','src/save.ts']]) {
    const c=ask(r,'mast_callers',{symbol,file_path}); console.log(symbol.padEnd(7),'verified',JSON.stringify(c.verified_callers.map(x=>`${x.caller_symbol}:${x.line} ${x.context} [${x.resolution}]`)),'potential',JSON.stringify(c.potential_matches.map(x=>`${x.file_path}:${x.line} ${x.context}`)),'nonCall',c.summary.checker_classified_non_call_site,'different',c.summary.checker_classified_different_declaration);
  }
  for(const s of ['View','plain']) console.log('mast_rename_impact',s,JSON.stringify(ask(r,'mast_rename_impact',{symbol:s}).summary));
}
