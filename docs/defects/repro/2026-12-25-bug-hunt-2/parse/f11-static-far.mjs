// A call in a static block more than 3 lines from any other member is in neither list.
import { project, mast, ask } from './lib.mjs';
const r=project({'a.ts':'export function register(x: unknown) { return x; }\n','b.ts':`import { register } from './a';




export class Panel {
  static table = new Map();

  static {
    const names = ['a', 'b'];
    for (const n of names) {
      Panel.table.set(n, 1);
    }
    register(Panel);
  }




  open() {}
}
`});mast(r,'index');const c=ask(r,'mast_callers',{symbol:'register'});console.log('verified',JSON.stringify(c.verified_callers),'potential',JSON.stringify(c.potential_matches.map(x=>x.file_path+' '+x.context)));console.log(ask(r,'mast_rename_impact',{symbol:'register'}).summary.checklist);
