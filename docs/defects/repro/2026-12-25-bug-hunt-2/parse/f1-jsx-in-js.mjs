// JSX in a .jsx or .js file: declarations and calls vanish; the same text in .tsx is right.
import { project, mast, ask, show } from './lib.mjs';
const list=`import { load } from './api';
export function List({ items }) {
  if (!items.length) return <p>No items yet</p>;
  return (
    <ul>
      {items.map((item) => (
        <li key={item.id}>{item.name}</li>
      ))}
    </ul>
  );
}
export function refresh() { load(); }
export function useList() { return load(); }
`;
for (const ext of ['tsx','jsx','js']) {
  const r=project({[`list.${ext}`]:list,'api.js':'export function load() { return 1 }\n'});
  show(`${ext}: index`,mast(r,'index'));
  show(`${ext}: status`,JSON.stringify(ask(r,'mast_status',{})));
  const e=ask(r,'mast_exports',{module_path:`list.${ext}`,file_path:`list.${ext}`}); show(`${ext}: exports`,typeof e==='string'?e:JSON.stringify({...e,exports:e.exports?.map(x=>x.name??x.symbol)}));
  show(`${ext}: callers of load`,JSON.stringify(ask(r,'mast_callers',{symbol:'load'})));
  const s=ask(r,'mast_search',{query:'refresh'}); show(`${ext}: search refresh`,JSON.stringify(s.results?.map(x=>[x.file_path,x.start_line??x.line,x.end_line,x.symbol_name??x.symbol,x.chunk_type])??s));
}
