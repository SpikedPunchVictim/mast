import {project,put,mast,git,HUNT} from './lib.mjs';import {writeFileSync,readFileSync,chmodSync,existsSync,mkdirSync,symlinkSync,statSync} from 'node:fs';import {join} from 'node:path';import {spawnSync,execFileSync} from 'node:child_process';
const F={'a.ts':'export function foo() {}\n'};
{ const r=project(F);const h=join(r,'.git/hooks/post-commit');mkdirSync(join(r,'.git/hooks'),{recursive:true});
  const orig=Buffer.from('#!/bin/sh\n# caf\xe9\necho "d\xe9ploy\xe9" > out.txt\n','latin1');writeFileSync(h,orig);chmodSync(h,0o755);
  console.log('latin1:',mast(r,'install-hooks'));const now=readFileSync(h);console.log('user bytes kept:',now.includes(orig.subarray(10)),'FFFD in file:',now.includes(Buffer.from('\ufffd')));}
{ const sub=project(F);const r=project(F);execFileSync('git',['-C',r,'-c','protocol.file.allow=always','submodule','add','-q',sub,'sub'],{stdio:'pipe'});console.log('submodule:',mast(join(r,'sub'),'install-hooks').split('\n').slice(0,3).join('\n'));}
{ const r=project(F);const w=r+'-wt';git(r,'worktree','add','-q','-b','br',w);console.log('worktree:',mast(w,'install-hooks'));}
{ const r=project(F);git(r,'config','core.hooksPath','.githooks');console.log('hooksPath:',mast(r,'install-hooks'));}
{ // cmd hook order: args and exit code of the user's hook with set -eu, bash strict, `$0`
  const r=project(F);const h=join(r,'.git/hooks/post-checkout');mkdirSync(join(r,'.git/hooks'),{recursive:true});writeFileSync(h,'#!/bin/bash\nset -euo pipefail\necho "args $1 $2 $3" > out.txt\n');chmodSync(h,0o755);mast(r,'install-hooks');
  mkdirSync(join(r,'node_modules/.bin'),{recursive:true});writeFileSync(join(r,'node_modules/.bin/mast'),`#!/bin/sh\nexec node ${HUNT}/dist-root/dist/cli/index.js "$@"\n`);chmodSync(join(r,'node_modules/.bin/mast'),0o755);
  const x=spawnSync('git',['checkout','-b','x'],{cwd:r,encoding:'utf8'});console.log('run:',x.status,x.stdout,x.stderr,readFileSync(join(r,'out.txt'),'utf8'));
  const y=spawnSync('git',['worktree','add',r+'-w2'],{cwd:r,encoding:'utf8'});console.log('wt add:',y.status,y.stderr.slice(-400),existsSync(r+'-w2/.mast'));
  // rebase / commit -a / GIT_INDEX_FILE
  put(r,{'b.ts':'export const b=1;\n'});git(r,'add','-A','a.ts','b.ts');const z=spawnSync('git',['-c','user.email=a@b','-c','user.name=t','commit','-m','m','b.ts'],{cwd:r,encoding:'utf8'});console.log('commit:',z.status,z.stdout.slice(-300),z.stderr.slice(-300));}
