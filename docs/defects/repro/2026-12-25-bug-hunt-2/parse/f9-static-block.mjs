// A call in a class static block, and a class's own JSDoc and decorator arguments, are in no answer.
import { project, mast, ask, show } from './lib.mjs';
const r=project({'a.ts':'export function register(x: unknown) { return x; }\n','b.ts':`import { register } from './a';
declare const Component: any;
/** Shows the walrusDoc panel. */
@Component({ selector: 'zebra-panel' })
export class Panel {
  /** memberDoc */
  open() {}
  static {
    register(Panel);
  }
}
`}); mast(r,'index');
show('callers of register',JSON.stringify(ask(r,'mast_callers',{symbol:'register'})));
show('rename',JSON.stringify(ask(r,'mast_rename_impact',{symbol:'register'}).summary));
for(const q of ['walrusDoc','zebra','selector','memberDoc'])show('search '+q,JSON.stringify(ask(r,'mast_search',{query:q}).results?.map(x=>x.file_path+':'+x.symbol_name)));
