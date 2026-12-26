// --checker: more shapes of the 3-line rule: an override next to the method it overrides.
import { project, mast, ask } from './lib.mjs';
const r=project({'tsconfig.json':'{"compilerOptions":{"strict":true,"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext"},"include":["*.ts"]}','a.ts':`export abstract class Shape { abstract area(): number; }
export class Square extends Shape { area() { return 1; } }
export function make() { return new Square(); }
`,'b.ts':`import { make } from './a.js';





export function use() { const s = make(); return s.area(); }
`});
console.log(mast(r,'index','--checker').trim());
for(const s of ['Shape.area','Square.area']){const c=ask(r,'mast_callers',{symbol:s});console.log(s,JSON.stringify(c.verified_callers),JSON.stringify(c.summary))}
