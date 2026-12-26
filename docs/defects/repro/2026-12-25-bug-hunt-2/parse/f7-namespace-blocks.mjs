// WRONG verified caller: a function of a namespace, called from another block of the same namespace, is linked to the top-level one of its name.
import { project, mast, ask, show } from './lib.mjs';
const r=project({'lib.ts':'export function get() { return "lib"; }\n','a.ts':`import { get } from './lib';
export namespace Http {
  export function get() { return "Http"; }
}
export namespace Http {
  export function load() { return get(); }
}
export const real = get();
`}); mast(r,'index');
show('get',JSON.stringify(ask(r,'mast_callers',{symbol:'get'})));
