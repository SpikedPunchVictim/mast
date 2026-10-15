#!/usr/bin/env python3
"""Stream Claude Code transcripts; emit one row per Bash call (full command, result chars, timestamps, cwd, next call).
usage: python3 -I extract_bash.py OUT_JSONL LABEL=PROJECT_DIR [...]
OUT holds another project's command text: scratch only ($T/m8), never committed."""
import json, os, sys, glob

def rsize(c):
    if isinstance(c, str): return len(c)
    return sum(len(b.get('text', '')) for b in c if isinstance(b, dict) and b.get('type') == 'text') if isinstance(c, list) else 0

def main():
    out = sys.argv[1]
    with open(out, 'w') as fo:
        for label, d in (a.split('=', 1) for a in sys.argv[2:]):
            for f in sorted(glob.glob(os.path.join(d, '**', '*.jsonl'), recursive=True)):
                parts = os.path.relpath(f, d).split(os.sep)
                sub = 'subagents' in parts
                session = parts[0].replace('.jsonl', '')
                seq, byid = [], {}
                with open(f, 'r', errors='replace') as fh:
                    for line in fh:
                        if '"tool_use"' not in line and '"tool_result"' not in line: continue
                        try: o = json.loads(line)
                        except Exception: continue
                        c = (o.get('message') or {}).get('content')
                        if not isinstance(c, list): continue
                        for it in c:
                            if not isinstance(it, dict): continue
                            if o.get('type') == 'assistant' and it.get('type') == 'tool_use':
                                inp = it.get('input') or {}
                                r = {'tool': it.get('name'), 'cmd': inp.get('command') if it.get('name') == 'Bash' else None,
                                     'arg': (inp.get('file_path') or inp.get('pattern') or '') if it.get('name') != 'Bash' else None,
                                     'ts_use': o.get('timestamp'), 'cwd': o.get('cwd'), 'ts_res': None, 'chars': None}
                                byid[it.get('id')] = r; seq.append(r)
                            elif o.get('type') == 'user' and it.get('type') == 'tool_result':
                                r = byid.get(it.get('tool_use_id'))
                                if r is not None:
                                    r['chars'] = rsize(it.get('content')); r['ts_res'] = o.get('timestamp')
                for i, r in enumerate(seq):
                    if r['tool'] != 'Bash': continue
                    nx = seq[i + 1] if i + 1 < len(seq) else None
                    fo.write(json.dumps({'project': label, 'session': session, 'sub': sub, 'seq': i, 'cmd': r['cmd'] or '',
                        'chars': r['chars'], 'ts_use': r['ts_use'], 'ts_res': r['ts_res'], 'cwd': r['cwd'],
                        'next_tool': nx['tool'] if nx else None, 'next': ((nx['cmd'] or nx['arg'] or '')[:400] if nx else None),
                        'next_cwd': nx['cwd'] if nx else None}) + '\n')
main()
