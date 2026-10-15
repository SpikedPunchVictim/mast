"""The proposed Bash-nudge matcher (rule text: PREREGISTRATION.txt). Pure functions, no I/O."""
import re, shlex

HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n.*?\n\s*\2\b", re.S)
SPLIT = re.compile(r'&&|\|\||;|\n|\|')
STRICT = re.compile(r'^(?:[A-Za-z_$][A-Za-z0-9_$]*)$')


def strict_ident(t):
    if len(t) < 4 or not STRICT.match(t): return False
    if '_' in t.strip('_'): return True
    if re.search(r'[a-z][A-Z]', t): return True            # camelCase / Pascal inner
    if re.match(r'^[A-Z][a-z]+[A-Za-z0-9]*$', t) and re.search(r'[A-Z]', t[1:]): return True
    if re.match(r'^[A-Z][A-Z0-9]{3,}$', t) and re.search(r'[A-Z]{4}', t): return True   # CONSTANT
    return False


def loose_ident(t):
    return bool(re.match(r'^[A-Za-z_]\w{3,}$', t))


def clean_pattern(p):
    p = re.sub(r'\\[bB<>]', '', p)
    p = re.sub(r'\\?\(\s*$', '', p)       # trailing "(" or "\("
    p = re.sub(r'\\\(', '', p) if p.endswith('\\(') else p
    return p.strip()


def tokens(seg):
    try: return shlex.split(seg, posix=True)
    except ValueError: return seg.split()


def strip_prefix(tk):
    i = 0
    while i < len(tk) and (re.match(r'^[A-Za-z_]\w*=', tk[i]) or tk[i] in ('rtk', 'proxy', 'command', 'time')):
        i += 1
    return tk[i:]


def parse_search(seg):
    """-> dict(tool, recursive, patterns, operands, includes_md) or None if seg is not grep/rg."""
    tk = strip_prefix(tokens(seg.strip()))
    if not tk: return None
    gitg = tk[:2] == ['git', 'grep']
    if gitg: tk = tk[1:]
    first = tk[0].split('/')[-1]
    if first not in ('grep', 'egrep', 'rg', 'fgrep'): return None
    rec, pat, ops, inc_md = False, None, [], False
    i, args = 1, tk
    valued = {'-e', '-f', '-m', '-A', '-B', '-C', '--include', '--exclude', '--exclude-dir', '-g', '--glob', '-t', '--type', '-T', '--max-count'}
    while i < len(args):
        a = args[i]
        if a == '--': ops += args[i + 1:]; break
        if a.startswith('--'):
            if a == '--recursive': rec = True
            if a.startswith('--include='):
                if re.search(r'\.(md|markdown)', a): inc_md = True
            elif a in valued: 
                i += 1
                if a in ('--include', '-g', '--glob') and i < len(args) and re.search(r'\.(md|markdown)', args[i]): inc_md = True
            i += 1; continue
        if a.startswith('-') and len(a) > 1:
            if a == '-e': 
                pat = (pat + '|' if pat else '') + (args[i + 1] if i + 1 < len(args) else ''); i += 2; continue
            if a in valued:
                if a in ('-g',) and i + 1 < len(args) and re.search(r'\.(md|markdown)', args[i + 1]): inc_md = True
                i += 2; continue
            if first in ('grep', 'egrep', 'fgrep') and re.search(r'[rR]', a[1:]) and not re.search(r'[AB C]\d', a): rec = True
            i += 1; continue
        if pat is None: pat = a
        else: ops.append(a)
        i += 1
    if pat is None: return None
    if first == 'rg' or gitg:
        rec = not any(re.search(r'\.\w{1,6}$', o) and '*' not in o for o in ops)
    return {'tool': first if not gitg else 'git grep', 'recursive': rec, 'pattern': pat, 'operands': ops, 'includes_md': inc_md}


def ident_pattern(pat, fn):
    p = clean_pattern(pat)
    alts = [clean_pattern(x) for x in re.split(r'\\\||\|', p)]
    return bool(alts) and all(fn(a) for a in alts) and len(alts) <= 6


def doc_target(ops):
    return any(re.search(r'\.(md|markdown)$', o) or re.match(r'^(?:\./)?(?:arch|docs)(?:/|$)', o) or '/arch/' in o or '/docs/' in o for o in ops)


def split_quoted(text):
    """Split on && || ; newline | outside quotes. Returns [(segment, followed_by_pipe)]."""
    out, cur, q, i = [], [], None, 0
    while i < len(text):
        ch = text[i]
        if q:
            cur.append(ch)
            if ch == q and (q == "'" or text[i - 1] != chr(92)): q = None
        elif ch in ("'", '"'):
            q = ch; cur.append(ch)
        elif ch == chr(92) and i + 1 < len(text):
            cur.append(ch); cur.append(text[i + 1]); i += 1
        elif ch in (';', chr(10)) or text[i:i + 2] in ('&&', '||') or ch == '|':
            piped = ch == '|' and text[i:i + 2] != '||'
            out.append((''.join(cur), piped)); cur = []
            if text[i:i + 2] in ('&&', '||'): i += 1
        else:
            cur.append(ch)
        i += 1
    out.append((''.join(cur), False))
    return [(s, p) for s, p in out if s.strip()]


def segments(cmd):
    main = HEREDOC.sub(lambda m: m.group(0).split('\n', 1)[0], cmd)
    return [s for s, _ in split_quoted(main)]


def class_a(cmd, loose=False):
    """Return the first matching segment's parse or None."""
    fn = loose_ident if loose else strict_ident
    for s in segments(cmd):
        r = parse_search(s)
        if r and r['recursive'] and not r['includes_md'] and not doc_target(r['operands']) and ident_pattern(r['pattern'], fn):
            r['seg'] = s.strip(); return r
    return None


def class_b(cmd):
    main = HEREDOC.sub(lambda m: m.group(0).split(chr(10), 1)[0], cmd)
    for s, piped in split_quoted(main):
        if piped: continue
        if '>' in s and re.search(r'cat\s*>', s): continue
        tk = strip_prefix(tokens(s.strip()))
        if tk and tk[0].split('/')[-1] == 'cat':
            ops = [a for a in tk[1:] if not a.startswith('-')]
            if len(ops) == 1 and re.search(r'\.(md|markdown)$', ops[0]) and '<<' not in s:
                return {'seg': s.strip(), 'file': ops[0]}
    return None
