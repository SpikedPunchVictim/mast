import fs from 'node:fs';
const [a,b,cl]=process.argv.slice(2);
const A=JSON.parse(fs.readFileSync(a,'utf8')).items['edge: POTENTIAL_CALL'], B=JSON.parse(fs.readFileSync(b,'utf8')).items['edge: POTENTIAL_CALL'];
console.log(Object.keys(A));
const cache=new Map();const S=(x,k)=>{let m=cache.get(x);if(!m){m={};cache.set(x,m)}return m[k]??(m[k]=new Set(x[k]??[]))};
const b1=fs.readFileSync(cl,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l)).filter(r=>r.cause.startsWith('B1')).map(r=>r.pair);
const B1=new Set(b1);
const st=(x,p)=>['agree','wrong','lacks','extra','unjudged'].find(k=>S(x,k).has(p))??'absent';
const moved={};for(const p of b1){const k=st(A,p)+' -> '+st(B,p);moved[k]=(moved[k]??0)+1}
console.log('B1 subset',b1.length,moved);
const all={};for(const k of ['agree','wrong','lacks','extra','unjudged'])for(const p of S(B,k))if(st(A,p)!==k){const kk=st(A,p)+' -> '+k;all[kk]=(all[kk]??0)+1}
console.log('all moves',all);
const lw=[...S(B,'wrong')].filter(p=>!S(A,'wrong').has(p));console.log('newly wrong',lw.length,lw);
const l2a=[...S(B,'agree')].filter(p=>S(A,'lacks').has(p));console.log('lacks->agree outside B1',l2a.filter(p=>!B1.has(p)).length);
console.log(l2a.filter(p=>!B1.has(p)).slice(0,20).join('\n'));
const rem=b1.filter(p=>S(B,'lacks').has(p));
const ch=new Map(fs.readFileSync(process.argv[3+1+1],'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l)).map(c=>[c.pair,c]));
const tally={};for(const p of rem){const c=ch.get(p);const k=p.split(' > ')[1].split(':')[1]+' res='+c?.res+' steps='+JSON.stringify(c?.steps?.map(s=>s.member+(s.called?'()':'')));tally[k]=(tally[k]??0)+1}
console.log('B1 still lacking',rem.length,tally);
