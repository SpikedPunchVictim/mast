// Half-written or misread files lose declarations; nothing in the answers says so.
import { project, mast, ask, show } from './lib.mjs';
const r=project({'half.ts':'export function one() {}\nexport function two() {\n  if (x) {\n    call(\n}\nexport function three() {}\nexport class Four { m() {} }\n','params.ts':'export function pick(type: string, of: number, using: boolean) { return type; }\nexport function after() {}\n','t.tsx':"export function A() { return <p>Terms & (the user's) rights</p>; }\nexport function B() { return <p>it's</p>; }\nexport function C() { return 1; }\n"});
show('index',mast(r,'index'));
for(const f of ['half.ts','params.ts','t.tsx']){const e=ask(r,'mast_exports',{file_path:f});const {_stats,...x}=e;show(f,JSON.stringify(x))}
const s=ask(r,'mast_status',{});show('status',JSON.stringify(s).slice(0,900));
