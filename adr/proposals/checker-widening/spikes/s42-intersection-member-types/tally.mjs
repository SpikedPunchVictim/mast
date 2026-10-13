import fs from 'node:fs'; import zlib from 'node:zlib';
const rows = zlib.gunzipSync(fs.readFileSync(process.argv[2])).toString().trim().split('\n').map(JSON.parse);
const tally = (xs, k) => { const m = new Map(); for (const x of xs) { const key = k(x); m.set(key, (m.get(key) ?? 0) + 1); } return [...m].sort((a,b)=>b[1]-a[1]); };
const inter = rows.filter(r => r.detail === 'intersection' || r.flags.includes('intersection') || r.flags.includes('object type literal'));
console.log('rows', rows.length, 'intersection-or-literal', inter.length, 'of them declared', inter.filter(r=>r.verdict==='declared').length);
const d = inter.filter(r=>r.verdict==='declared');
console.log('\n## detail x flags (declared)'); for (const [k,n] of tally(d, r=>r.detail+' || '+r.flags.join(',')).slice(0,25)) console.log(String(n).padStart(5), k);
console.log('\n## member read (declared, detail=intersection)'); for (const [k,n] of tally(d.filter(r=>r.detail==='intersection'), r=>(r.text.match(/\.(\w+)\s*\??\.\s*\w+\s*(<[^()]*>)?\(/)||[])[1]).slice(0,12)) console.log(String(n).padStart(5), k);
console.log('\n## root kind (declared, detail=intersection)'); for (const [k,n] of tally(d.filter(r=>r.detail==='intersection'), r=>r.root.replace(/\(.*?\)/g,'()')).slice(0,12)) console.log(String(n).padStart(5), k);
