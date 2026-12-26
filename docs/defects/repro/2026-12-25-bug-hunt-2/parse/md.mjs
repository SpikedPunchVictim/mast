// Markdown shapes: which headings mast sees, against a CommonMark reading written by hand.
import { project, mast, ask } from './lib.mjs';
const T='```';
const cases={
 listfence:[`# A\n\n- ${T}bash\n  # install\n  npm i\n  ${T}\n\n## B\n\ntext\n\n${T}sh\n# comment one\n${T}\n\n## C\n\n${T}\nx\n${T}\n\n## D\n`,['A','B','C','D']],
 listfence2:[`# A\n\n1. Do\n\n    ${T}bash\n    # install\n    ${T}\n\n## B\n`,['A','B']],
 deepfence:[`# A\n\n- a\n  - b\n\n    ${T}bash\n# flush left comment\n    ${T}\n\n## B\n`,['A','B']],
 quote:[`# A\n\n> ${T}\n> # not\n> ${T}\n\n> ## Quoted\n\n## B\n`,['A','B']],
 nested:[`# A\n\n${T}${'`'}md\n${T}js\n# no\n${T}\n# no\n${T}${'`'}\n\n## B\n`,['A','B']],
 tilde:[`# A\n~~~\n# no\n${T}\n# no\n~~~\n## B\n`,['A','B']],
 dup:['# A\n\n## Setup\n\none\n\n## Setup\n\ntwo\n\n# B\n\n## Setup\n',['A','Setup','Setup','B','Setup']],
 fm:['---\ntitle: X\n# c\n---\n# A\n',['A']], fmhr:['---\n\n# A\n\n---\n\n# B\n',['A','B']], fmdots:['---\ntitle: X\n...\n# A\n\ntext\n\n---\n\n# B\n',['A','B']],
 hr:['# A\n\n---\n\n## B\n\n---\n## C\n',['A','B','C']],
 html:[`# A\n<details>\n<summary>x</summary>\n\n## In\n\n</details>\n<pre>\n# no\n</pre>\n## B\n`,['A','In','B']],
 table:['# A\n| a | b |\n|---|---|\n| # x | y |\n## B\n',['A','B']],
 crlf:['# A\r\n\r\n```\r\n# no\r\n```\r\n## B ##\r\n',['A','B']],
 emph:['# *A* `b` [c](d)\n## B {#id}\n',['*A* `b` [c](d)','B {#id}']],
 indent:['# A\n\n    # code\n\n   ## B\n',['A','B']],
};
const r=project(Object.fromEntries(Object.entries(cases).map(([k,v])=>[k+'.md',v[0]]))); console.log(mast(r,'index').trim());
for(const [k,[,want]] of Object.entries(cases)){let o=ask(r,'mast_outline',{paths:[k+'.md']});if(typeof o!=='string')o=JSON.stringify(o);const got=o.split('\n').map(l=>/^\d+-\d+ \d+c\s+#+ (.*)$/.exec(l)?.[1]).filter(x=>x!==undefined);console.log(JSON.stringify(got)===JSON.stringify(want)?'ok ':'BAD',k,JSON.stringify(got),got.length?'':o.slice(0,300))}
