import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process'; import { dirname, join } from 'node:path';
export const H=process.env.H;
const env={...process.env,TMPDIR:H+'/tmp',HOME:H+'/tmp/home',NO_COLOR:'1'};
export function project(files){const r=realpathSync(mkdtempSync(H+'/tmp/r-'));for(const[f,t]of Object.entries(files)){mkdirSync(dirname(join(r,f)),{recursive:true});writeFileSync(join(r,f),t)}return r}
export function mast(cwd,...a){try{return execFileSync(process.execPath,[(process.env.BUILD??H+'/build')+'/dist/cli/index.js',...a],{cwd,encoding:'utf8',env,stdio:['ignore','pipe','pipe']})}catch(e){return `EXIT ${e.status}\n${e.stdout}${e.stderr}`}}
export function ask(cwd,tool,args){const o=mast(cwd,'query',tool,JSON.stringify(args));try{const j=JSON.parse(o);delete j._stats;return j}catch{return o}}
export const show=(l,x)=>console.log(`\n# ${l}\n${typeof x==='string'?x.trim():JSON.stringify(x,null,1)}`);
