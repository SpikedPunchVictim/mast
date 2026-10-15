"""Parse one recorded tool call (cmd <= 300 chars, from calls.jsonl) into doc-read ops.
Best effort: anything not understood makes the whole call 'unparsed' (never guessed)."""
import re, shlex, posixpath, glob as _glob, os

NOOP = {'echo', 'printf', 'pwd', 'true', 'false', 'test', '[', 'set', 'setopt', 'export', 'unset', ':', 'sleep', 'time', 'wait', 'date', 'mkdir'}
ANCHOR = re.compile(r'(?:^|/)((?:arch|\.agents)(?:/.*)?)$')
FOR_RE = re.compile(r'for\s+(\w+)\s+in\s+([^;\n]+?)\s*;\s*do\b(.*?)(?:;|\n)\s*done\b', re.S)


def is_write(cmd):
    """heredoc / output redirect / tee / in-place edit, judged outside quotes; >/dev/null and 2>&1 are not writes"""
    t = re.sub(r"'[^']*'|\"(?:\\.|[^\"\\])*\"", "''", cmd)
    t = re.sub(r'\d*>&\d|\d*>\s*/dev/null|&>\s*/dev/null', '', t)
    return bool(re.search(r'<<|>>?|\btee\b|\bsed\s+-i|perl\s+-p?i', t))


class Unparsed(Exception):
    pass


def split_top(s, seps):
    """split s on separators (longest first) outside quotes / $( ) / ${ }."""
    out, cur, i, q, depth = [], [], 0, None, 0
    while i < len(s):
        c = s[i]
        if q:
            cur.append(c)
            if c == '\\' and q == '"' and i + 1 < len(s):
                cur.append(s[i + 1]); i += 2; continue
            if c == q:
                q = None
            i += 1; continue
        if c == '\\' and i + 1 < len(s):
            cur.append(c); cur.append(s[i + 1]); i += 2; continue
        if c in '\'"':
            q = c; cur.append(c); i += 1; continue
        if c == '$' and i + 1 < len(s) and s[i + 1] in '({':
            depth += 1; cur.append(c); i += 1; continue
        if c in ')}' and depth:
            depth -= 1
        if depth == 0:
            hit = next((sp for sp in seps if s.startswith(sp, i)), None)
            if hit:
                out.append(''.join(cur)); cur = []; i += len(hit); continue
        cur.append(c); i += 1
    out.append(''.join(cur))
    return [x.strip() for x in out if x.strip()]


def expand_loops(cmd):
    for _ in range(3):
        m = FOR_RE.search(cmd)
        if not m:
            break
        var, items, body = m.group(1), m.group(2), m.group(3)
        if '$(' in items or '{' in items:
            raise Unparsed('loop-items')
        toks = shlex.split(items)
        if len(toks) > 40:
            raise Unparsed('loop-long')
        rep = ';'.join(re.sub(r'\$\{%s\}|\$%s\b' % (var, var), t, body) for t in toks)
        cmd = cmd[:m.start()] + rep + cmd[m.end():]
    if re.search(r'\b(?:for|while|until)\s', cmd) and 'done' in cmd:
        raise Unparsed('loop')
    return cmd


def wrap_ls(s):
    """$(ls X) / $(/bin/ls X) -> X"""
    return re.sub(r'\$\(\s*(?:/bin/|/usr/bin/)?ls\s+(?:-\w+\s+)*([^)]*?)\s*\)', r'\1', s)


def strip_q(v):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in '\'"':
        return v[1:-1]
    return v


def sed_pieces(script):
    """-> list of ('range',a,b|None) | ('name',regex,eof) ; raises Unparsed"""
    res = []
    for p in split_top(script, [';', '\n']):
        p = p.strip()
        m = re.fullmatch(r'(\d+),(\d+)p', p)
        if m: res.append(('range', int(m[1]), int(m[2]))); continue
        m = re.fullmatch(r'(\d+),\$p', p)
        if m: res.append(('range', int(m[1]), None)); continue
        m = re.fullmatch(r'(\d+)p', p)
        if m: res.append(('range', int(m[1]), int(m[1]))); continue
        m = re.fullmatch(r'/(.+?)/\s*,\s*\$p', p)
        if m: res.append(('name', m[1], True)); continue
        m = re.fullmatch(r'/(.+?)/\s*,\s*/(.+?)/p?', p)
        if m: res.append(('name', m[1], False)); continue
        m = re.fullmatch(r'@@LINE:(\w+)@@,\$p', p)
        if m: res.append(('lineof', m[1], True)); continue
        raise Unparsed('sed-script')
    return res


def bre_to_py(p, ere):
    if not ere:
        # BRE: \| \( \) \+ \? \{ \} are operators; bare ( ) | + ? { } are literals
        out, i = [], 0
        while i < len(p):
            c = p[i]
            if c == '\\' and i + 1 < len(p):
                n = p[i + 1]
                out.append(n if n in '|()+?{}' else ('\\b' if n in '<>' else '\\' + n)); i += 2; continue
            out.append('\\' + c if c in '|()+?{}' else c); i += 1
        p = ''.join(out)
    else:
        p = p.replace('\\<', r'\b').replace('\\>', r'\b')
    for k, v in (('[[:space:]]', r'\s'), ('[[:alpha:]]', '[A-Za-z]'), ('[[:digit:]]', r'\d'), ('[[:alnum:]]', '[A-Za-z0-9]'), ('[:space:]', r'\s'), ('[:digit:]', r'\d')):
        p = p.replace(k, v)
    return p


HEADINGISH = re.compile(r'^\^?\s*(?:\\?\()?\s*#{1,6}')


def is_generic_heading_pattern(pat):
    stripped = re.sub(r'\\\||\||\\\(|\\\)|\(|\)|\^|#|\\s|\s|\*|\+|\[#\]|\{\d,?\d*\}|\.\*|\$', '', pat)
    return stripped == ''


class Ctx:
    def __init__(self, repo):
        self.repo = repo
        self.cache = {}

    def rel(self, tok, cwd):
        if tok.startswith('~'):
            raise Unparsed('home')
        if '$' in tok or '`' in tok:
            raise Unparsed('var')
        p = tok if tok.startswith('/') else posixpath.join(cwd or '', tok)
        p = posixpath.normpath(p)
        m = ANCHOR.search(p)
        if not m:
            return None
        return m.group(1)

    def files(self, rel):
        """expand glob under repo; returns sorted list of repo-relative md files (dirs -> all md below)"""
        key = rel
        if key in self.cache:
            return self.cache[key]
        full = os.path.join(self.repo, rel)
        res = []
        for f in sorted(_glob.glob(full, recursive=True)):
            if os.path.isdir(f):
                for r, _, fs in os.walk(f):
                    res += [os.path.relpath(os.path.join(r, x), self.repo) for x in fs if x.endswith('.md')]
            elif f.endswith('.md'):
                res.append(os.path.relpath(f, self.repo))
        res = sorted(set(res))
        self.cache[key] = (res, os.path.isdir(full))
        return self.cache[key]


def strip_prefix(tokens):
    while tokens and (re.fullmatch(r'\w+=\S*', tokens[0]) or tokens[0] in ('rtk', 'proxy', 'command', 'builtin')):
        tokens = tokens[1:]
    if tokens:
        tokens[0] = os.path.basename(tokens[0])
    return tokens


def parse_call(row, ctx):
    """-> dict(status, ops, reason). ops: dicts with kind, files (repo-rel), extras."""
    cmd = row['cmd']
    trunc = row['full_len'] > len(cmd)
    ops = []
    try:
        if row['tool'] == 'Read':
            m = re.match(r'Read (\S+) offset=(\S+) limit=(\S+)', cmd)
            if not m:
                raise Unparsed('read-fmt')
            rel = ctx.rel(m[1], None)
            if rel is None or not rel.endswith('.md'):
                raise Unparsed('foreign')
            files, _ = ctx.files(rel)
            if not files:
                raise Unparsed('missing')
            if m[2] == 'None' and m[3] == 'None':
                ops.append(dict(kind='WHOLE', files=files))
            else:
                a = int(m[2]) if m[2] != 'None' else 1
                b = a + int(m[3]) - 1 if m[3] != 'None' else None
                ops.append(dict(kind='RANGE', files=files, a=a, b=b))
            return dict(status='ok', ops=ops, trunc=trunc)
        if is_write(cmd):
            raise Unparsed('write-or-heredoc')
        cmd = expand_loops(wrap_ls(cmd))
        vars_, cwd = {}, None
        for stmt in split_top(cmd, ['&&', '||', ';', '\n']):
            stmt = wrap_ls(stmt)
            m = re.match(r'(?:export\s+)?(\w+)=(.*)$', stmt, re.S)
            if m and not re.match(r'\w+=\S*\s+\S', stmt):
                name, val = m[1], m[2]
                g = re.fullmatch(r'\$\(\s*(?:/usr/bin/)?grep\s+-n\s+(["\'])(.+?)\1\s+(\S+)[^)]*\)', val.strip())
                if g:
                    vars_[name] = ('LINEOF', g[2], g[3])
                    continue
                if val.strip().startswith('$(') or '`' in val:
                    vars_[name] = None
                    continue
                v = strip_q(val)
                v = re.sub(r'\$\{(\w+)\}|\$(\w+)', lambda mm: vars_.get(mm[1] or mm[2]) if isinstance(vars_.get(mm[1] or mm[2]), str) else mm[0], v)
                vars_[name] = v
                continue

            def sub(mm):
                v = vars_.get(mm[1] or mm[2], 'MISSING')
                if isinstance(v, tuple) and v[0] == 'LINEOF':
                    vars_.setdefault('_lineof', []).append(v)
                    return '@@LINE:%d@@' % (len(vars_['_lineof']) - 1)
                if v == 'MISSING' or v is None:
                    return mm[0]
                return v
            stmt = re.sub(r'\$\{(\w+)\}|\$(\w+)', sub, stmt)
            stages = split_top(stmt, ['||', '|'])
            if not stages:
                continue
            try:
                toks = strip_prefix(shlex.split(stages[0]))
            except ValueError:
                raise Unparsed('shlex')
            if not toks:
                continue
            c = toks[0]
            if c == 'cd':
                tgt = toks[1] if len(toks) > 1 else ''
                if '$' in tgt:
                    raise Unparsed('cd-var')
                cwd = tgt if tgt.startswith('/') or cwd is None else posixpath.join(cwd, tgt)
                continue
            if c in NOOP or c in ('ls', 'find') and not any(('arch' in t or '.agents' in t or '.md' in t) for t in toks[1:]):
                continue
            args = toks[1:]
            tail_stages = stages[1:]
            ops += read_ops(c, args, tail_stages, ctx, cwd, vars_, row)
        if not ops:
            raise Unparsed('no-ops')
        return dict(status='ok', ops=ops, trunc=trunc)
    except Unparsed as e:
        return dict(status='unparsed', reason=str(e), ops=ops, trunc=trunc)
    except (IndexError, ValueError, KeyError, TypeError) as e:
        return dict(status='unparsed', reason='exc:' + type(e).__name__, ops=ops, trunc=trunc)


def resolve_paths(toks, ctx, cwd):
    files, any_dir = [], False
    for t in toks:
        rel = ctx.rel(t, cwd)
        if rel is None:
            raise Unparsed('foreign')
        fs, isdir = ctx.files(rel)
        if not fs:
            raise Unparsed('foreign' if re.search(r'\.(?:mjs|js|ts|py|json|sh|txt|log|yml|yaml|sql|csv)$', rel) else 'missing')
        files += fs
        any_dir = any_dir or isdir
    return sorted(set(files)), any_dir


def pipe_range(tail_stages, nfiles):
    """cat F | head -N  /  sed -n a,bp  -> narrowing range"""
    for st in tail_stages[:1]:
        try:
            t = shlex.split(st)
        except ValueError:
            return None
        t = strip_prefix(t)
        if t and t[0] == 'head':
            m = re.search(r'-n?\s*(\d+)', ' '.join(t[1:]))
            if m:
                return (1, int(m[1]))
        if t and t[0] == 'sed' and '-n' in t:
            for x in t[1:]:
                m = re.fullmatch(r'["\']?(\d+),(\d+)p["\']?', x)
                if m:
                    return (int(m[1]), int(m[2]))
    return None


def read_ops(c, args, tail_stages, ctx, cwd, vars_, row):
    ops = []
    if c == 'sed':
        script, paths, i = None, [], 0
        while i < len(args):
            a = args[i]
            if a in ('-n', '-E', '-r'): i += 1; continue
            if a == '-e': script = args[i + 1]; i += 2; continue
            if a.startswith('-') and len(a) > 1: raise Unparsed('sed-flag')
            if script is None: script = a
            else: paths.append(a)
            i += 1
        if script is None or not paths:
            raise Unparsed('sed-stdin')
        pieces = sed_pieces(script)
        files, _ = resolve_paths(paths, ctx, cwd)
        for f in files:
            for p in pieces:
                if p[0] == 'range':
                    ops.append(dict(kind='RANGE', files=[f], a=p[1], b=p[2]))
                elif p[0] == 'name':
                    ops.append(dict(kind='SECTION_NAME', files=[f], rx=p[1], eof=p[2]))
                else:
                    lo = vars_['_lineof'][int(p[1])]
                    ops.append(dict(kind='SECTION_NAME', files=[f], rx=lo[1], eof=True, from_var=True))
        return ops
    if c == 'awk':
        a = [x for x in args if not x.startswith('-')]
        if len(a) < 2:
            raise Unparsed('awk-shape')
        prog, paths = a[0], a[1:]
        m = re.match(r'/(\^#.+?)/\s*(?:,\s*(0|\$|/(.+?)/)|\{\s*p\s*=\s*1\s*\}\s*p\s*$)', prog.replace('\\/', '/'))
        if not m:
            raise Unparsed('awk-prog')
        files, _ = resolve_paths(paths, ctx, cwd)
        for f in files:
            ops.append(dict(kind='SECTION_NAME', files=[f], rx=m[1], eof=(m[2] in (None, '0', '$'))))
        return ops
    if c in ('cat', 'head', 'tail', 'wc', 'nl', 'bat'):
        a = list(args)
        n = None
        rng_tail = None
        if c in ('head', 'tail'):
            j, rest = 0, []
            while j < len(a):
                x = a[j]
                m = re.fullmatch(r'-n?(\+?\d+)', x)
                if m: n = m[1]; j += 1; continue
                if x == '-n' and j + 1 < len(a): n = a[j + 1]; j += 2; continue
                if x.startswith('-') and len(x) > 1: j += 1; continue
                rest.append(x); j += 1
            a = rest
            if n is None: n = '10'
        else:
            a = [x for x in a if not x.startswith('-')]
        if not a:
            raise Unparsed('stdin')
        files, _ = resolve_paths(a, ctx, cwd)
        for f in files:
            if c == 'wc':
                ops.append(dict(kind='SIZE', files=[f]))
            elif c == 'head':
                ops.append(dict(kind='RANGE', files=[f], a=1, b=int(n.lstrip('+')), head=True))
            elif c == 'tail':
                if n.startswith('+'): ops.append(dict(kind='RANGE', files=[f], a=int(n[1:]), b=None))
                else: ops.append(dict(kind='RANGE', files=[f], a=-int(n), b=None, tail=True))
            else:
                pr = pipe_range(tail_stages, len(files))
                if pr: ops.append(dict(kind='RANGE', files=[f], a=pr[0], b=pr[1]))
                else: ops.append(dict(kind='WHOLE', files=[f]))
        return ops
    if c in ('ls', 'find'):
        a = [x for x in args if not x.startswith('-')]
        if c == 'find': a = a[:1]
        files, _ = resolve_paths(a, ctx, cwd)
        for st_ in tail_stages[:1]:
            try:
                t = strip_prefix(shlex.split(st_))
            except ValueError:
                break
            if t and t[0] in ('grep', 'egrep'):
                pats = [x for x in t[1:] if not x.startswith('-')]
                if pats:
                    try:
                        rx = re.compile(bre_to_py(pats[0], t[0] == 'egrep' or '-E' in t), re.I if '-i' in t else 0)
                    except re.error:
                        break
                    files = [f for f in files if rx.search(os.path.basename(f))]
            elif t and t[0] == 'head':
                m = re.search(r'-n?\s*(\d+)', ' '.join(t[1:]))
                if m: files = files[:int(m[1])]
        if not files:
            raise Unparsed('empty-list')
        return [dict(kind='LIST', files=files)]
    if c in ('grep', 'egrep', 'rg', 'fgrep'):
        return grep_ops(c, args, ctx, cwd, row)
    raise Unparsed('tool:' + c)


def grep_ops(c, args, ctx, cwd, row):
    ere = c in ('egrep', 'rg')
    fixed = c == 'fgrep'
    icase = word = rec = count = listonly = False
    m1 = None
    pats, pos, i = [], [], 0
    ctxn = 0
    while i < len(args):
        a = args[i]
        if a == '--':
            pos += args[i + 1:]; break
        if a.startswith('--'):
            if a in ('--include', '--exclude', '--exclude-dir', '-e', '--regexp', '-g', '--glob', '--type', '-t'):
                if a in ('--regexp',): pats.append(args[i + 1])
                i += 2; continue
            if a in ('--recursive',): rec = True
            if a == '--ignore-case': icase = True
            if a == '--extended-regexp': ere = True
            i += 1; continue
        if a.startswith('-') and len(a) > 1:
            fl = a[1:]
            j = 0
            while j < len(fl):
                ch = fl[j]
                if ch in 'rR': rec = True
                elif ch == 'i': icase = True
                elif ch == 'E': ere = True
                elif ch == 'F': fixed = True
                elif ch == 'w': word = True
                elif ch == 'c': count = True
                elif ch in 'lL': listonly = True
                elif ch == 'e':
                    pats.append(fl[j + 1:] if j + 1 < len(fl) else args[i + 1])
                    if j + 1 >= len(fl): i += 1
                    break
                elif ch == 'm':
                    m1 = fl[j + 1:] or args[i + 1]
                    if not fl[j + 1:]: i += 1
                    break
                elif ch in 'ABC':
                    v = fl[j + 1:] or args[i + 1]
                    if not fl[j + 1:]: i += 1
                    ctxn = max(ctxn, int(v) if v.isdigit() else 0)
                    break
                elif ch in 'nHhoqsIaUv' or ch.isdigit():
                    if ch == 'v': raise Unparsed('grep-v')
                else:
                    raise Unparsed('grep-flag')
                j += 1
            i += 1; continue
        pos.append(a); i += 1
    if not pats:
        if not pos: raise Unparsed('grep-nopat')
        pats = [pos[0]]; pos = pos[1:]
    if not pos:
        raise Unparsed('grep-stdin')
    pat = '|'.join(f'(?:{bre_to_py(p, ere) if not fixed else re.escape(p)})' for p in pats)
    if word: pat = r'\b(?:' + pat + r')\b'
    try:
        rx = re.compile(pat, re.I if icase else 0)
    except re.error:
        raise Unparsed('regex')
    files, isdir = resolve_paths(pos, ctx, cwd)
    if isdir and not rec:
        raise Unparsed('grep-dir-norec')
    raw = pats[0]
    if all(is_generic_heading_pattern(p) and '#' in p for p in pats):
        return [dict(kind='HEAD', files=files)]
    if m1 and re.fullmatch(r'\^?\s*\w+:?\s*', raw) and len(files) >= 1 and raw.rstrip().endswith(':') or (m1 and re.match(r'\^\w+:', raw)):
        return [dict(kind='FM', files=files)]
    named = any(HEADINGISH.match(p) for p in pats)
    return [dict(kind='GREP', files=files, rx=rx, named=named, ctx=ctxn, count=count, listonly=listonly, rec=rec, dirscope=isdir, m1=bool(m1))]
