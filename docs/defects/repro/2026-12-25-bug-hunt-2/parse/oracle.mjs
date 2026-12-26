// usage: node oracle.mjs cases/x.txt [filter] [--checker] [--keep]
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { createRequire } from 'node:module';
const H=process.env.H; const req=createRequire(H+'/build/package.json');
const ts=req('typescript'); const Database=req('better-sqlite3');
process.env.TMPDIR=H+'/tmp'; process.env.NO_COLOR='1'; process.env.HOME=H+'/tmp/home';
const args=process.argv.slice(2); const flags=args.filter(a=>a.startsWith('--')); const [file,filter]=args.filter(a=>!a.startsWith('--'));
const checker=flags.includes('--checker');
function parse(t){const ps=[];let p,f;for(const l of t.split('\n')){if(l.startsWith('=== ')){p={name:l.slice(4).trim(),files:{}};ps.push(p);f=null}else if(l.startsWith('--- ')){f=l.slice(4).trim();p.files[f]=''}else if(f)p.files[f]+=l+'\n'}return ps}
export function mast(cwd,...a){try{return execFileSync(process.execPath,[H+'/build/dist/cli/index.js',...a],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']})}catch(e){return 'EXIT '+e.status+e.stdout+e.stderr}}
const CO={target:99,module:99,moduleResolution:100,allowJs:true,checkJs:true,strict:true,jsx:1,experimentalDecorators:false,noEmit:true,skipLibCheck:true,types:[],lib:['lib.esnext.d.ts','lib.dom.d.ts']};
function declName(d){ // -> {name} or null as mast would name it
  if(!d)return null; let n=d;
  const top=x=>{let p=x.parent; return p&&ts.isSourceFile(p)};
  const id=x=>x.name?x.name.getText():null;
  if(ts.isFunctionDeclaration(n))return top(n)?id(n):null;
  if(ts.isClassLike(n)||ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n))return top(n)?id(n):null;
  if((ts.isArrowFunction(n)||ts.isFunctionExpression(n))&&n.parent&&ts.isVariableDeclaration(n.parent))n=n.parent;
  if(ts.isVariableDeclaration(n)){const st=n.parent?.parent;return st&&ts.isVariableStatement(st)&&top(st)?id(n):null}
  if(ts.isConstructorDeclaration(n)){const c=declName(n.parent);return c&&c+'.constructor'}
  if(ts.isMethodDeclaration(n)||ts.isMethodSignature(n)||ts.isAccessor(n)||ts.isPropertyDeclaration(n)||ts.isPropertySignature(n)){if(!(ts.isClassLike(n.parent)||ts.isInterfaceDeclaration(n.parent)))return null;const c=declName(n.parent);return c&&c+'.'+id(n)}
  return null}
function callerName(n){let r='<top level>';for(let x=n;x&&!ts.isSourceFile(x);x=x.parent){
  if(ts.isFunctionDeclaration(x)&&ts.isSourceFile(x.parent))r=x.name?.text??r;
  else if(ts.isClassDeclaration(x)&&ts.isSourceFile(x.parent)){if(r==='<top level>'||!r.startsWith('.'))r=x.name?.text??r;else r=(x.name?.text)+r}
  else if((ts.isMethodDeclaration(x)||ts.isAccessor(x)||ts.isConstructorDeclaration(x))&&ts.isClassDeclaration(x.parent)&&ts.isSourceFile(x.parent.parent))r='.'+(x.name?.getText()??'constructor');
  else if(ts.isVariableDeclaration(x)&&ts.isVariableStatement(x.parent.parent)&&ts.isSourceFile(x.parent.parent.parent)&&x.initializer&&(ts.isArrowFunction(x.initializer)||ts.isFunctionExpression(x.initializer)))r=x.name.getText()}
  return r}
const seen={wrong:0,silent:0,pot:0,ok:0,norow:0};
for(const p of parse(readFileSync(file,'utf8'))){
  if(filter&&!p.name.includes(filter))continue;
  const root=realpathSync(mkdtempSync(H+'/tmp/o-'));
  const files=p.files; if(!files['tsconfig.json'])files['tsconfig.json']='{"compilerOptions":{"target":"esnext","module":"esnext","moduleResolution":"bundler","allowJs":true,"checkJs":true,"strict":true,"jsx":"preserve"},"include":["**/*"]}';
  for(const[f,t]of Object.entries(files)){mkdirSync(dirname(join(root,f)),{recursive:true});writeFileSync(join(root,f),t)}
  const opts={...CO}; try{const c=JSON.parse(files['tsconfig.json']);const pc=ts.convertCompilerOptionsFromJson(c.compilerOptions??{},root);Object.assign(opts,pc.options)}catch{}
  opts.noEmit=true;opts.types=[];
  const src=Object.keys(files).filter(f=>/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(f)).map(f=>join(root,f));
  const prog=ts.createProgram(src,opts);const tc=prog.getTypeChecker();
  const diags=flags.includes('--diag')?ts.getPreEmitDiagnostics(prog).map(d=>`${d.file?relative(root,d.file.fileName)+':'+(d.file.getLineAndCharacterOfPosition(d.start).line+1):''} ${ts.flattenDiagnosticMessageText(d.messageText,' ')}`):[];
  const out=mast(root,'index',...(checker?['--checker']:[])); if(/EXIT|rror/.test(out))console.log(p.name,'INDEX:',out.slice(0,600));
  const db=new Database(join(root,'.mast/graph.db'),{readonly:true});
  const edges=db.prepare(`select e.*,s.name fs,s.line fl,f.path ff,t.name ts,t.kind tk,t.line tl,g.path tf from edges e join symbols s on s.id=e.from_id join files f on f.id=s.file_id join symbols t on t.id=e.to_id join files g on g.id=t.file_id where e.edge_type='POTENTIAL_CALL'`).all();
  const syms=db.prepare('select s.name,s.kind,s.line,f.path from symbols s join files f on f.id=s.file_id').all();
  if(flags.includes('--dump')){for(const s of syms)console.log('  sym',s.path,s.line,s.kind,s.name);for(const e of edges)console.log('  edge',e.ff,e.call_line,e.fs,'->',e.tf,e.ts,e.resolution,e.one_of??'')}
  db.close();
  const calls=[];
  for(const f of src){const sf=prog.getSourceFile(f);if(!sf){console.log('no sf',f);continue}
    const visit=n=>{let sig=null,callee=null;
      if(ts.isCallExpression(n)||ts.isNewExpression(n)){callee=n.expression}
      else if(ts.isTaggedTemplateExpression(n))callee=n.tag;
      else if(ts.isDecorator(n)&&!ts.isCallExpression(n.expression))callee=n.expression;
      else if((ts.isJsxOpeningElement(n)||ts.isJsxSelfClosingElement(n))&&/^[A-Z]|\./.test(n.tagName.getText()))callee=n.tagName;
      if(callee&&callee.kind!==ts.SyntaxKind.ImportKeyword){
        let ds=[];try{sig=tc.getResolvedSignature(n)}catch{}
        if(sig?.declaration)ds.push(sig.declaration);
        let s=null;try{s=callee.kind===ts.SyntaxKind.SuperKeyword?null:tc.getSymbolAtLocation(ts.isPropertyAccessExpression(callee)?callee.name:callee)}catch{}
        if(s&&s.flags&ts.SymbolFlags.Alias)s=tc.getAliasedSymbol(s);
        if(s)ds.push(...(s.declarations??[]));
        const t=ds.map(d=>({name:declName(d),file:relative(root,d.getSourceFile().fileName)})).filter(d=>!d.file.startsWith('..'));
        // class members of `new X`
        const names=new Set(t.filter(x=>x.name).map(x=>x.file+'#'+x.name));
        const start=sf.getLineAndCharacterOfPosition(n.getStart()).line+1,end=sf.getLineAndCharacterOfPosition(callee.end).line+1;
        const last=ts.isPropertyAccessExpression(callee)?sf.getLineAndCharacterOfPosition(callee.name.getStart()).line+1:start;
        calls.push({f:relative(root,f),start,end,last,text:n.getText().split('\n')[0].slice(0,70),names,raw:ds.length,anyT:t.length,caller:callerName(n),kind:ts.SyntaxKind[n.kind]});
      }
      ts.forEachChild(n,visit)};visit(sf)}
  const lines=[];
  const base=n=>n.replace(/\.constructor$/,'');
  const okEdge=new Set();
  edges.forEach((e,i)=>{const k=e.tf+'#'+e.ts;
    const near=calls.filter(c=>c.f===e.ff&&e.call_line>=c.start&&e.call_line<=Math.max(c.end,c.last));
    const hit=near.filter(c=>[...c.names].some(n=>base(n)===base(k)));
    const hitC=hit.filter(c=>c.caller===e.fs);
    if(!hit.length){seen.wrong++;lines.push(`  WRONG ${e.ff}:${e.call_line} ${e.fs} -> ${k} [${e.resolution}${e.one_of?' oneof'+e.one_of:''}] ctx=${JSON.stringify(e.context).slice(0,60)}; ts: ${near.map(c=>c.text+' => '+([...c.names].join('|')||('unnamed:'+c.anyT+'/'+c.raw))).join(' ;; ')}`)}
    else if(!hitC.length){lines.push(`  CALLER? ${e.ff}:${e.call_line} ${e.fs} vs ${hit.map(c=>c.caller)} -> ${k}`)}
  });
  const cache={};
  const missing=new Map();
  for(const c of calls){if(!c.names.size){continue}
    const hit=edges.find(e=>e.ff===c.f&&e.one_of==null&&[...c.names].some(n=>base(n)===base(e.tf+'#'+e.ts))&&(e.fs===c.caller||(e.call_line>=c.start&&e.call_line<=c.last)));
    if(hit){seen.ok++;continue}
    const n=[...c.names][0];const[tf,nm]=n.split('#');
    if(!syms.some(s=>s.path===tf&&base(s.name)===base(nm))){seen.norow++;}
    cache[n]??=(()=>{const o=mast(root,'query','mast_callers',JSON.stringify({symbol:nm,file_path:tf}));try{return JSON.parse(o)}catch{return {err:o.slice(0,300),potential_matches:[],verified_callers:[]}}})();
    const r=cache[n];if(r.err){lines.push('  ERR '+n+r.err);continue}
    const pot=(r.potential_matches??[]).some(m=>m.file_path===c.f&&(m.context===c.caller||m.context===''||m.context==null||c.caller==='<top level>'||!/^[\w$.#]+$/.test(m.context)));const potF=(r.potential_matches??[]).filter(m=>m.file_path===c.f).map(m=>m.line+':'+m.context);
    const hints=Object.keys(r).filter(k=>!['verified_callers','potential_matches','summary','_stats'].includes(k));
    if(pot)seen.pot++;else seen.silent++;
    lines.push(`  ${pot?'pot   ':'SILENT'} ${c.f}:${c.start} ${c.caller} ${c.kind} \`${c.text}\` -> ${n}${syms.some(s=>s.path===tf&&base(s.name)===base(nm))?'':' (no row)'} ${hints.join(',')}${pot?'':' potfile='+potF.slice(0,6).join('|')}`)}
  if(lines.length||diags.length){console.log('## '+p.name+(flags.includes('--keep')?' '+root:''));for(const l of lines)if(!(flags.includes('--quiet')&&l.startsWith('  pot'))&&!(flags.includes('--bare')&&/SILENT|pot  /.test(l)&&/-> \S+#[^ ]*\./.test(l)))console.log(l);for(const d of diags)console.log('  diag',d)}
  if(!flags.includes('--keep'))rmSync(root,{recursive:true,force:true});
}
console.log(JSON.stringify(seen));
