#!/usr/bin/env python3
"""Replay grizzly-style shell chains and mast equivalents on the copied arch trees. usage: replay.py ROOT_DIR(containing sv-proj,pl-proj,sv-state,pl-state) MAST_DIST_INDEX_JS"""
import subprocess,sys,json,os
R,MAST=sys.argv[1:3]
env={k:v for k,v in os.environ.items() if k!='FORCE_COLOR'}; env['NO_COLOR']='1'
def sh(proj,cmd):
    r=subprocess.run(['bash','-c',cmd],cwd=f'{R}/{proj}-proj',capture_output=True,text=True)
    return len(r.stdout)+len(r.stderr)
def mast(proj,tool,args):
    r=subprocess.run(['node',MAST,'query',tool,json.dumps(args),'.','--state-dir',f'{R}/{proj}-state','--json'],cwd=f'{R}/{proj}-proj',capture_output=True,text=True,env=env)
    t=r.stdout.strip()
    try: d=json.loads(t); n=len(d.get('results',[])); 
    except Exception: n=-1
    return len(t),n
T='arch/proposals/06-edge-server/tasks/T-06-337-*.md'
S=[
 ('S1 section by name: Handoff 2026-10-13 fix after first review (sv T-06-337)',
  ('sv',f'f=$(ls {T}); grep -n "^## " $f; sed -n 178,235p $f'),
  ('sv','mast_search',{'query':'Handoff 2026-10-13 the fix after the first review','file_pattern':'arch/proposals/06-edge-server/tasks/T-06-337*','language':'markdown','limit':1})),
 ('S2 term inside one file (grants-unavailable in T-06-337)',
  ('sv',f'f=$(ls {T}); grep -n "grants-unavailable" $f | cut -c1-250'),
  ('sv','mast_search',{'query':'grants-unavailable','file_pattern':'arch/proposals/06-edge-server/tasks/T-06-337*','language':'markdown','limit':3})),
 ('S3 frontmatter status of one task',
  ('sv',f'f=$(ls {T}); head -12 $f'),
  ('sv','mast_search',{'query':'T-06-337 status epic depends_on reviewed_by','file_pattern':'arch/proposals/06-edge-server/tasks/T-06-337*','language':'markdown','limit':1})),
 ('S4 status across docs: which tasks are status: ready',
  ('sv','grep -rl "^status: ready" arch/proposals | head -40'),
  ('sv','mast_search',{'query':'status: ready','language':'markdown','limit':20})),
 ('S5 cross-doc term (AUDIT_BEARING_CONTEXT_KEYS) in arch',
  ('pl','grep -rn "AUDIT_BEARING_CONTEXT_KEYS" arch | cut -c1-300 | head -20'),
  ('pl','mast_search',{'query':'AUDIT_BEARING_CONTEXT_KEYS','language':'markdown','limit':8})),
 ('S6 resolve task id -> path',
  ('sv',f'ls {T}'),
  ('sv','mast_search',{'query':'T-06-337','file_pattern':'arch/proposals/*/tasks/T-06-337*','language':'markdown','limit':1})),
 ('S7 one named section of an ADR (pl arch/010 invariant 9 area): grep -n + sed 690,716',
  ('pl','f=$(ls arch/010-*.md); grep -n "^## " $f | head -40; sed -n 690,716p $f | cut -c1-520'),
  ('pl','mast_search',{'query':'invariant 9 audit completeness','file_pattern':'arch/010-*.md','language':'markdown','limit':2})),
 ('S8 ADR table row lookup: grep "^| P[0-9]* |" style (sv PATTERNS-like table in arch/edge/DECISIONS.md)',
  ('sv','grep -n "^| D" arch/edge/DECISIONS.md | cut -c1-200 | head -20'),
  ('sv','mast_search',{'query':'DECISIONS table decision row','file_pattern':'arch/edge/DECISIONS.md','language':'markdown','limit':3})),
]
for name,(p,c),(p2,tool,a) in S:
    s=sh(p,c); m,n=mast(p2,tool,a)
    print(f'{name}\n   shell chars={s}   mast {tool} chars={m} (hits={n})')
