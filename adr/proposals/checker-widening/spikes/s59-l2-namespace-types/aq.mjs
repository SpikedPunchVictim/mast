import fs from 'node:fs';
const [a,b]=process.argv.slice(2);
const c=p=>JSON.parse(fs.readFileSync(p)).items['edge: POTENTIAL_CALL'];
const A=c(a),B=c(b);
const K=['agree','wrong','lacks','extra','unjudged'];
const SA={},SB={};for(const k of K){SA[k]=new Set(A[k]||[]);SB[k]=new Set(B[k]||[]);}
const cal=p=>p.split(' > ')[1];
const top=(l,n=10)=>Object.entries(l.reduce((m,p)=>(m[cal(p)]=(m[cal(p)]||0)+1,m),{})).sort((x,y)=>y[1]-x[1]).slice(0,n);
const st=p=>K.find(k=>SB[k].has(p))||'absent';
const lostW=[...SA.wrong].filter(p=>!SB.wrong.has(p));
const lostA=[...SA.agree].filter(p=>!SB.agree.has(p));
console.log('wrong',SA.wrong.size,'->',SB.wrong.size,'left',lostW.length,'new',[...SB.wrong].filter(p=>!SA.wrong.has(p)).length);
console.log('left that are ICodeEditor.getModel',lostW.filter(p=>cal(p).endsWith(':ICodeEditor.getModel')).length);
console.log('left top',JSON.stringify(top(lostW)));
const cnt=(l)=>l.reduce((m,p)=>(m[st(p)]=(m[st(p)]||0)+1,m),{});
console.log('left wrong now in',JSON.stringify(cnt(lostW)));
console.log('agree lost',lostA.length,'now in',JSON.stringify(cnt(lostA)));
console.log('agree lost top',JSON.stringify(top(lostA)));
