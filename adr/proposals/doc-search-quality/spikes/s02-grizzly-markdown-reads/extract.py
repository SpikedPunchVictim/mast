#!/usr/bin/env python3
"""Stream Claude Code JSONL transcripts; emit one row per Markdown-touching tool call.

usage: python3 -I extract.py OUT_CALLS_JSONL LABEL=PROJECT_DIR [LABEL=PROJECT_DIR ...]

Reads <PROJECT_DIR>/**/*.jsonl (sessions + subagents). Writes metadata only: no result content.
Also writes OUT_CALLS_JSONL.totals.json (per-project totals over ALL tool results).
"""
import json, os, re, sys, glob

MD = re.compile(r'\.md\b|\.markdown\b', re.I)
ARCH = re.compile(r'(?:^|[\s/\'"=:])arch(?:/|\b)')
MUT = re.compile(r'\b(?:rm|mv|cp|touch|tee|mkdir)\b|>>?\s*\S+\.md|sed\s+-i|perl\s+-pi')


def result_size(content):
    if isinstance(content, str):
        return len(content)
    n = 0
    if isinstance(content, list):
        for b in content:
            if isinstance(b, dict) and b.get('type') == 'text':
                n += len(b.get('text', ''))
    return n


HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n.*?\n\s*\2\b", re.S)
SEG = re.compile(r'&&|\|\||;|\n')
GITW = re.compile(r'^\s*(?:\S+=\S*\s+)*(?:rtk\s+(?:proxy\s+)?)?git\s+(?:-C\s+\S+\s+)?(?:add|commit|status|checkout|switch|merge|branch|worktree|rebase|push|stash|reset|clone|config|cherry-pick|restore|rm|mv|fetch|pull|remote|tag)\b')
PLAN = re.compile(r'(?:^|[\s/])plan\s+([a-z]+)\b|plan-cli/bin/(?:dev|run)\.js\s+([a-z]+)\b|\bnpm run plan -- ([a-z]+)')
READV = r'\b(?:sed|grep|egrep|rg|cat|head|tail|awk|ls|find|wc|nl|cut|less|jq|tree|diff|sort|uniq|xargs|stat)\b|\bgit\s+(?:-C\s+\S+\s+)?(?:show|diff|log|cat-file|ls-tree)\b'


def intent_of(seg):
    c = seg
    L = []

    def has(p):
        return re.search(p, c) is not None
    if has(r'\bgit\s+(?:-C\s+\S+\s+)?(?:log|show|diff|blame|ls-tree|cat-file)\b'):
        L.append('git_history')
    if has(r"\bsed\s+-n\b|NR\s*(?:>=|==|<=|>)|\bhead\s+-n?\s*\d+[^|]*\|\s*tail\b|tail\s+-n?\s*\+\d+"):
        L.append('line_range')
    if has(r"(?:grep|rg)\b[^|]*['\"]\^\\?\s*\(?#|(?:grep|rg)\b[^|]*\^#{1,6}|awk[^|]*/\^#|awk[^|]*\^##|grep\b[^|]*\^\(#"):
        L.append('toc_headings')
    if has(r"(?i)\bstatus\b\s*[:=|*]|\^status|\*\*status|front.?matter|\bdeciders?\b|\bsupersed|\bblocked_by\b|\bdepends_on\b|\^epic|\breviewed_by\b"):
        L.append('frontmatter_status')
    if re.match(r'\s*(?:rtk\s+proxy\s+)?(?:/usr/bin/|/bin/)?(?:head|tail)\b', c) and 'line_range' not in L:
        L.append('file_head_tail')
    if has(r'\]\(|\[\[|\.\./') and has(r'\b(?:grep|rg)\b'):
        L.append('crossref_links')
    if has(r"(?:grep|rg)\b[^|]*['\"]\^?\s*\\?\|"):
        L.append('table_row')
    if has(r'```|fence'):
        L.append('code_block')
    if has(r'\b(?:ls|find|tree|fd)\b') and not has(r'\b(?:sed|grep|rg|cat|head|awk)\b'):
        L.append('dir_listing')
    if has(r'\bwc\b') and not L:
        L.append('size_probe')
    if has(r'\bcat\s+(?!>)(?:-n\s+)?[^|<>]*') and not has(r'\bcat\s*>') and has(r'\bcat\s+(?:-n\s+)?[^|<>&;]*(?:\.md\b|arch|\$)'):
        L.append('whole_file')
    if has(r'\b(?:rg|grep|egrep)\b'):
        if has(r'\b[A-Z]{1,3}-\d{2,3}(?:-\d+)?\b|\bD\d{2,4}\b|\bADR-?\d+|\bAC-?\d+|\bREQ-?\d+|\bQ-\d+'):
            L.append('id_lookup')
        L.append('content_search')
    if not L:
        L.append('other_read')
    return L


ORDER = ['plan_cli', 'line_range', 'toc_headings', 'frontmatter_status', 'crossref_links', 'table_row',
         'code_block', 'id_lookup', 'whole_file', 'dir_listing', 'file_head_tail', 'content_search',
         'git_history', 'size_probe', 'script_reads_md', 'other_read', 'write_only']


def primary(labels):
    for o in ORDER:
        if o in labels:
            return o
    return labels[0]


def scope_of(text):
    if ARCH.search(text):
        return 'arch'
    if re.search(r'\.agents/|\.claude/', text):
        return 'agents_md'
    return 'other_md'


def analyze_bash(cmd):
    """Return dict or None. Splits heredoc bodies off first: a body is a write or a script, not a read."""
    bodies = [m.group(0) for m in HEREDOC.finditer(cmd)]
    main = HEREDOC.sub(lambda m: m.group(0).split('\n', 1)[0], cmd)
    plan_subs = []
    for seg in SEG.split(main):
        m = PLAN.search(seg)
        if m:
            plan_subs.append(next(g for g in m.groups() if g))
    wvars = set(re.findall(r'\b(\w+)=\$?\(?[^;&|\n]*?(?:\.md\b|arch)', main))
    labels, reader_md, reader_other = [], 0, 0
    for seg in SEG.split(main):
        s = seg.strip()
        if not s or GITW.match(s) or PLAN.search(s):
            continue
        if not re.search(READV, s):
            continue
        touches = bool(MD.search(s) or ARCH.search(s) or any(re.search(r'\$\{?%s\b' % v, s) for v in wvars))
        if touches:
            reader_md += 1
            labels += intent_of(s)
        else:
            reader_other += 1
    script_md = any((MD.search(b) or ARCH.search(b)) and re.search(r'open\(|readFile|glob', b) for b in bodies)
    write_md = bool(re.search(r'(?:>>?|tee(?:\s+-a)?)\s*\S*(?:\.md\b|\$\{?[fFT]\b)', cmd))
    if plan_subs:
        labels.append('plan_cli')
    if script_md and not labels:
        labels.append('script_reads_md')
    if not labels:
        if not (MD.search(main) or ARCH.search(main)) and not plan_subs:
            return None
        if write_md or bodies:
            labels.append('write_only')
        else:
            return None
    return {'labels': sorted(set(labels)), 'plan_subs': plan_subs, 'reader_md': reader_md, 'reader_other': reader_other,
            'pure': reader_other == 0, 'write': write_md, 'scope': scope_of(main + ' ' + ' '.join(bodies if script_md else []))}


def classify(name, inp):
    """Return (scope, certainty, primary_intent, labels, text) or None."""
    if name == 'Bash':
        cmd = inp.get('command', '')
        a = analyze_bash(cmd)
        if a is None:
            return None
        return (a['scope'], 'pure' if a['pure'] else 'mixed', primary(a['labels']), a['labels'], cmd, a)
    if name == 'Read':
        p = inp.get('file_path', '')
        if not MD.search(p):
            return None
        lab = 'line_range' if (inp.get('offset') or inp.get('limit')) else 'whole_file'
        sc = 'arch' if '/arch/' in p else ('agents_md' if re.search(r'/\.(?:agents|claude)/', p) else 'other_md')
        return (sc, 'explicit_md', lab, [lab],
                f"Read {p} offset={inp.get('offset')} limit={inp.get('limit')}", {'range_lines': inp.get('limit')})
    if name == 'Grep':
        blob = ' '.join(str(inp.get(k, '')) for k in ('path', 'glob', 'type'))
        pat = str(inp.get('pattern', ''))
        if not (MD.search(blob) or ARCH.search(blob) or inp.get('type') == 'md'):
            return None
        labs = []
        if re.search(r'\^\s*#', pat):
            labs.append('toc_headings')
        if re.search(r'(?i)status|front', pat):
            labs.append('frontmatter_status')
        if re.search(r'\]\(|\[\[', pat):
            labs.append('crossref_links')
        if re.search(r'[A-Z]{2,}-\d+|\bD\d{2,4}\b|ADR', pat):
            labs.append('id_lookup')
        labs.append('content_search')
        return ('arch' if ARCH.search(blob) else 'other_md',
                'explicit_md' if MD.search(blob) else 'arch_dir_only', primary(labs), labs,
                f"Grep pattern={pat} path={inp.get('path')} glob={inp.get('glob')} mode={inp.get('output_mode')}", {})
    if name == 'Glob':
        blob = str(inp.get('pattern', '')) + ' ' + str(inp.get('path', ''))
        if not (MD.search(blob) or ARCH.search(blob)):
            return None
        return ('arch' if ARCH.search(blob) else 'other_md', 'explicit_md' if MD.search(blob) else 'arch_dir_only',
                'dir_listing', ['dir_listing'], f"Glob {blob}", {})
    if name.startswith('mcp__mast__'):
        return ('mast', 'mast', 'mast_' + name.split('__')[-1], ['mast'], json.dumps(inp), {})
    return None


TAGS = {
    'id_glob': r"\b[TQEPS]-\d{1,3}(?:-\d{1,4})?-?\*|arch/\d{3}-\*|\*/tasks/|\bls\b[^;|&]*\bT-\d",
    'named_section': r"(?:grep|awk|sed|rg)\b[^|;]*['\"/]\^?#{1,6}\s?[A-Za-z][A-Za-z ]+",
    'awk_range': r"awk\s+'/[^/]+/\s*,\s*[/0]",
    'cut_trunc': r"\bcut\s+-c",
    'head_cap': r"\|\s*head\b",
    'grep_line_nums': r"\b(?:grep|rg)\s+-[a-zA-Z]*n",
    'recursive_over_arch': r"(?:grep|rg)\s+-[a-zA-Z]*[rR][^|;]*arch|git grep[^|;]*arch|(?:grep|rg)\b[^|;]*arch/(?:\*|proposals\b)(?![^|;]*T-)",
    'multi_corpus': r"(?:grep|rg)\b[^|;]*\barch\b[^|;]*\b(?:typescript|docs|features|python|website|\.agents)\b|(?:grep|rg)\b[^|;]*\b(?:typescript|docs|features|python|website|\.agents)\b[^|;]*\barch\b",
    'sed_after_var': r"sed\s+-n\s+['\"]?\$",
}
KEYS = re.compile(r"\b[TQ]-\d{1,3}-\d{1,4}\b|\bE-\d{1,3}\b|arch/\d{3}-|/(?:PROPOSAL|DECISIONS|MVP[\w-]*|README|IMPLEMENTATION)\.md|\bP\d{2}\b")


def tags_of(text):
    return [k for k, p in TAGS.items() if re.search(p, text)]


def keys_of(text):
    return sorted(set(m.group(0) for m in KEYS.finditer(text)))[:6]


def range_lines(r):
    ex = r.get('extra') or {}
    if r['tool'] == 'Read':
        return ex.get('range_lines')
    if r['tool'] != 'Bash':
        return None
    m = re.search(r"sed\s+-n\s+['\"]?(\d+),(\d+)p", r['text'])
    return int(m.group(2)) - int(m.group(1)) + 1 if m else None


def main():
    out = sys.argv[1]
    projects = [a.split('=', 1) for a in sys.argv[2:]]
    totals = {}
    with open(out, 'w') as fo:
        for label, d in projects:
            T = totals.setdefault(label, {'all_calls': 0, 'all_result_chars': 0, 'md_calls': 0, 'md_result_chars': 0,
                                           'by_tool_all_chars': {}, 'by_tool_all_calls': {}, 'files': 0})
            files = sorted(glob.glob(os.path.join(d, '**', '*.jsonl'), recursive=True))
            for f in files:
                T['files'] += 1
                parts = os.path.relpath(f, d).split(os.sep)
                is_sub = 'subagents' in parts
                session = parts[0].replace('.jsonl', '')
                agent = os.path.basename(f).replace('.jsonl', '') if is_sub else 'main'
                calls = {}
                seq = []
                with open(f, 'r', errors='replace') as fh:
                    for line in fh:
                        if '"tool_use"' not in line and '"tool_result"' not in line:
                            continue
                        try:
                            o = json.loads(line)
                        except Exception:
                            continue
                        msg = o.get('message') or {}
                        content = msg.get('content')
                        if not isinstance(content, list):
                            continue
                        t = o.get('type')
                        for it in content:
                            if not isinstance(it, dict):
                                continue
                            if t == 'assistant' and it.get('type') == 'tool_use':
                                name = it.get('name', '')
                                cl = classify(name, it.get('input') or {})
                                row = {'tool': name, 'seq': len(seq), 'ts': o.get('timestamp'),
                                       'branch': o.get('gitBranch'), 'md': cl is not None, 'chars': None}
                                if cl:
                                    row['scope'], row['certainty'], row['intent'], row['labels'], row['text'], row['extra'] = cl
                                calls[it.get('id')] = row
                                seq.append(row)
                            elif t == 'user' and it.get('type') == 'tool_result':
                                r = calls.get(it.get('tool_use_id'))
                                if r is not None:
                                    r['chars'] = result_size(it.get('content'))
                for r in seq:
                    ch = r['chars'] or 0
                    T['all_calls'] += 1
                    T['all_result_chars'] += ch
                    T['by_tool_all_chars'][r['tool']] = T['by_tool_all_chars'].get(r['tool'], 0) + ch
                    T['by_tool_all_calls'][r['tool']] = T['by_tool_all_calls'].get(r['tool'], 0) + 1
                    if r['md']:
                        T['md_calls'] += 1
                        T['md_result_chars'] += ch
                chain, gap = 0, 99
                for r in seq:
                    if r['md'] and r['scope'] != 'mast':
                        if gap > 3:
                            chain += 1
                        gap = 0
                        r['chain'] = chain
                    else:
                        gap += 1
                for r in seq:
                    if not r['md']:
                        continue
                    fo.write(json.dumps({
                        'project': label, 'session': session, 'agent': agent, 'branch': r['branch'],
                        'seq': r['seq'], 'ts': r['ts'], 'tool': r['tool'], 'scope': r['scope'],
                        'certainty': r['certainty'], 'intent': r['intent'], 'labels': r['labels'],
                        'cmd': r['text'][:300], 'result_chars': r['chars'], 'chain': r.get('chain'),
                        'seq_total': len(seq), 'plan_subs': (r.get('extra') or {}).get('plan_subs'), 'write': (r.get('extra') or {}).get('write'), 'range_lines': range_lines(r), 'tags': tags_of(r['text']), 'keys': keys_of(r['text']), 'full_len': len(r['text'])}) + '\n')
    with open(out + '.totals.json', 'w') as ft:
        json.dump(totals, ft, indent=1)


if __name__ == '__main__':
    main()
