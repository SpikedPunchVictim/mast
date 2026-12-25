import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
// BUILD: a folder with a compiled mast in dist/, its package.json and node_modules. Test projects go to TMPDIR.
export const HUNT=import.meta.dirname;
export const BUILD=process.env.BUILD;
export const { runIndex } = await import(BUILD+'/dist/indexer/index.js');
export const { resolveConfig } = await import(BUILD+'/dist/store/config.js');
export const dbm = await import(BUILD+'/dist/graph/db.js');
export const { withServer, pause } = await import('../../../../eval-suite/workbench.mjs');
export const git=(cwd,...a)=>execFileSync('git',['-C',cwd,'-c','user.email=a@b','-c','user.name=t',...a],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
export function put(root,files){for(const[p,t]of Object.entries(files)){if(t===null){rmSync(join(root,p),{recursive:true});continue}mkdirSync(dirname(join(root,p)),{recursive:true});writeFileSync(join(root,p),t);}}
export function project(files,{commit=true}={}){const r=realpathSync(mkdtempSync(join(tmpdir(),'p-')));git(r,'init','-q','-b','main');put(r,{'.gitignore':'.mast\nnode_modules\n',...files});if(commit){git(r,'add','-A');git(r,'commit','-qm','x');}return r;}
export function mast(cwd,...a){try{return execFileSync(process.execPath,[BUILD+'/dist/cli/index.js',...a],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,HOME:join(tmpdir(),'home')}});}catch(e){return 'EXIT '+e.status+'\n'+e.stdout+e.stderr}}
export const helpers = await import(BUILD+'/dist/mcp/tools/_helpers.js').catch(()=>null);
export const q = await import(BUILD+'/dist/graph/queries.js');
export function cfg(root,state){return resolveConfig({cwd:root,projectRoot:root,projectRootOverride:root,stateDirOverride:state??join(root,'.mast')});}
export async function callers(db,name,file){const s=await q.querySymbolByName(db,name,file);if(!s.length)return 'NO SYMBOL';const r=await q.queryVerifiedCallers(db,(q.declarationsOf?q.declarationsOf(s):s).map(x=>x.id),false);return r.map(x=>`${x.file_path}:${x.line} ${x.caller_symbol}`).sort();}
export async function withDb(config,f){const db=dbm.openDatabase(config.resolved_state_dir);try{return await f(db)}finally{await db.destroy()}}
