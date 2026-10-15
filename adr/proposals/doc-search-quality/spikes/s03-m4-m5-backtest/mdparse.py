"""Throwaway port of the heading/front-matter scan in src/ast/extractors/markdown.ts, plus the three
counterfactual renderers (outline, section, locate). Pure functions; no I/O except load().

Output formats (explicit, these are what the character counts measure):

OUTLINE (one file):
  line 1   <path> | <nlines> lines | <nchars> chars
  line 2   fm: key=value key=value ...        (flat scalars; list values as [a,b,c]; each value cut at 60 chars; omitted if no front matter)
  then     <start>-<end> <subtree_chars>c <indent><hashes> <heading text>      one per heading, all levels
OUTLINE (directory/glob):
  one line per file:  <path> | <title> | status=.. epic=.. depends_on=..   (title = fm title, else first H1; only fm keys present)
SECTION:
  line 1   <path>:<start>-<end> <chars>c  <file > ancestor > heading path>
  then     the section text verbatim (subtree by default)
LOCATE (per hit = mast chunk, i.e. heading section of level <= depth, default 2):
  <path>:<start>-<end> <file > ancestor > heading path>
    L<n>: <matching line cut at 200 chars>        (1 or 2 lines; the first matching lines)
  preceded by a one-line header "<k> hits[, showing <limit>]" ; "0 hits" when empty
"""
import re, os

HEADING_RE = re.compile(r'^(#{1,6})\s+(.*?)\s*#*\s*$')
FENCE_RE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*?)\s*$')
FM_RE = re.compile(r'^---\s*$')
KV_RE = re.compile(r'^([A-Za-z_][\w.-]*):\s*(.*?)\s*$')


class Doc:
    __slots__ = ('path', 'lines', 'cum', 'headings', 'fm', 'fm_end', 'nchars', 'ends')


def _fm_end(lines):
    if not lines or not FM_RE.match(lines[0]):
        return 0
    for i in range(1, len(lines)):
        if FM_RE.match(lines[i]):
            return i + 1
    return 0


def parse(path, text):
    d = Doc()
    d.path = path
    text = text.lstrip('﻿').replace('\r\n', '\n')
    lines = text.split('\n')
    if lines and lines[-1] == '':
        lines.pop()
    d.lines = lines
    cum = [0]
    for l in lines:
        cum.append(cum[-1] + len(l) + 1)
    d.cum = cum
    d.nchars = cum[-1]
    d.fm_end = _fm_end(lines)
    fm, last = {}, None
    for l in lines[1:d.fm_end - 1] if d.fm_end else []:
        m = KV_RE.match(l)
        if m:
            last = m.group(1)
            fm[last] = m.group(2)
        elif last and l.lstrip().startswith('- '):
            v = l.lstrip()[2:].strip()
            cur = fm.get(last, '')
            fm[last] = (cur[:-1] + ',' + v + ']') if cur.startswith('[') and cur.endswith(']') else '[' + v + ']'
    d.fm = fm
    # fence handling as in markdown.ts (closer = bare fence same char, >= length; unclosable opener = text)
    fences = []
    for l in lines:
        m = FENCE_RE.match(l)
        if not m:
            fences.append(None)
            continue
        mk, info = m.group(1), m.group(2)
        if mk[0] == '`' and '`' in info:
            fences.append(None)
            continue
        fences.append((mk[0], len(mk), info.strip() == ''))
    n = len(lines)
    longest = {c: [0] * (n + 1) for c in '`~'}
    for c in '`~':
        for i in range(n - 1, -1, -1):
            f = fences[i]
            here = f[1] if f and f[2] and f[0] == c else 0
            longest[c][i] = max(here, longest[c][i + 1])
    heads, opened = [], None
    for i in range(d.fm_end, n):
        f = fences[i]
        if opened is not None:
            if f and f[2] and f[0] == opened[0] and f[1] >= opened[1]:
                opened = None
            continue
        if f and longest[f[0]][i + 1] >= f[1]:
            opened = f
            continue
        m = HEADING_RE.match(lines[i])
        if m:
            heads.append({'line': i + 1, 'level': len(m.group(1)), 'text': m.group(2)})
    # extents: own_end = line before next heading; sub_end = line before next heading of level <= own
    for k, h in enumerate(heads):
        h['own_end'] = heads[k + 1]['line'] - 1 if k + 1 < len(heads) else n
        e = n
        for j in range(k + 1, len(heads)):
            if heads[j]['level'] <= h['level']:
                e = heads[j]['line'] - 1
                break
        h['sub_end'] = e
    stack = []
    for h in heads:
        while stack and stack[-1]['level'] >= h['level']:
            stack.pop()
        stack.append(h)
        h['path'] = ' > '.join([os.path.basename(path)] + [s['text'] for s in stack])
    d.headings = heads
    d.ends = n
    return d


def chars(d, a, b):
    a = max(1, a)
    b = min(d.ends, b)
    return 0 if b < a else d.cum[b] - d.cum[a - 1]


def text_of(d, a, b):
    return '\n'.join(d.lines[max(1, a) - 1:min(d.ends, b)]) + '\n'


# ---------------------------------------------------------------- outline
def outline_file(d, depth=6):
    out = [f'{d.path} | {d.ends} lines | {d.nchars} chars']
    if d.fm:
        out.append('fm: ' + ' '.join(f'{k}={v[:60]}' for k, v in d.fm.items()))
    for h in d.headings:
        if h['level'] > depth:
            continue
        out.append(f"{h['line']}-{h['sub_end']} {chars(d, h['line'], h['sub_end'])}c {'  ' * (h['level'] - 1)}{'#' * h['level']} {h['text']}")
    return '\n'.join(out) + '\n'


FM_FIELDS = ('status', 'epic', 'depends_on')


def outline_line(d):
    title = d.fm.get('title') or next((h['text'] for h in d.headings if h['level'] == 1), '')
    extra = ' '.join(f'{k}={d.fm[k][:40]}' for k in FM_FIELDS if k in d.fm)
    return f'{d.path} | {title[:100]} | {extra}'.rstrip(' |') + '\n'


# ---------------------------------------------------------------- section
def _hdr(d, a, b, path):
    return f'{d.path}:{a}-{b} {chars(d, a, b)}c  {path}\n'


def section_text(d, h, subs=True):
    b = h['sub_end'] if subs else h['own_end']
    return _hdr(d, h['line'], b, h['path']) + text_of(d, h['line'], b)


def section_chars(d, h, subs=True):
    return len(section_text(d, h, subs))


def preamble_chars(d):
    b = (d.headings[0]['line'] - 1) if d.headings else d.ends
    return len(_hdr(d, 1, b, os.path.basename(d.path))) + chars(d, 1, b)


# ---------------------------------------------------------------- locate
def chunks(d, depth=2):
    """mast chunks: preamble + one per heading level <= depth (own text up to next boundary heading)."""
    bounds = [h for h in d.headings if h['level'] <= depth]
    res = []
    first = bounds[0]['line'] if bounds else d.ends + 1
    if first > 1:
        res.append((1, first - 1, os.path.basename(d.path)))
    for k, h in enumerate(bounds):
        e = bounds[k + 1]['line'] - 1 if k + 1 < len(bounds) else d.ends
        # path from the full heading stack (deeper headings are folded but ancestors count)
        res.append((h['line'], e, h['path']))
    return res


def locate_hits(d, rx, depth=2, nlines=2):
    """Return list of (chunk_start, chunk_end, path, [matching (lineno,text)...]) for chunks with a match."""
    ch = chunks(d, depth)
    hits = []
    ci = 0
    for ln in range(1, d.ends + 1):
        if rx.search(d.lines[ln - 1]):
            while ci < len(ch) and ch[ci][1] < ln:
                ci += 1
            if ci >= len(ch):
                break
            if hits and hits[-1][0] == ch[ci][0]:
                if len(hits[-1][3]) < nlines:
                    hits[-1][3].append((ln, d.lines[ln - 1]))
            else:
                hits.append((ch[ci][0], ch[ci][1], ch[ci][2], [(ln, d.lines[ln - 1])]))
    return hits


def locate_render(docs_hits, limit=10, linecut=200):
    """docs_hits: list of (doc, hits) in file order. Returns rendered text."""
    flat = [(d, h) for d, hs in docs_hits for h in hs]
    k = len(flat)
    head = f'{k} hits' + (f', showing {limit}' if k > limit else '') + '\n'
    out = [head]
    for d, (a, b, path, ml) in flat[:limit]:
        out.append(f'{d.path}:{a}-{b} {path}\n')
        for ln, t in ml:
            out.append(f'  L{ln}: {t.strip()[:linecut]}\n')
    return ''.join(out), k
