import {existsSync,writeFileSync} from 'node:fs';
const {runIndex,cfg,pause,withDb}=await import('./lib.mjs');const [,,root,who]=process.argv;
const plan={A:{compared:['A1','B1'],'caller cleared':['A2','B2']},B:{compared:['B1','A2'],written:['B2','A-done']}}[who];
globalThis.__at=async(point)=>{const p=plan[point];if(!p)return;if(process.env.SHOW)await withDb(cfg(root),async db=>{const e=await db.selectFrom('edges as e').innerJoin('symbols as f','f.id','e.from_id').innerJoin('symbols as t','t.id','e.to_id').select(['f.name as f','e.edge_type as k','t.name as t']).execute();console.log(who,point,'|',e.map(x=>x.f+' '+x.k+' '+x.t).join(', '),'| waiting',(await db.selectFrom('edge_repair_pending').selectAll().execute()).map(x=>JSON.stringify(x)).join())});writeFileSync(root+'/.sig-'+p[0],'');while(!existsSync(root+'/.sig-'+p[1]))await pause(5);};
await runIndex(cfg(root),{incremental:true});writeFileSync(root+'/.sig-'+who+'-done','');
