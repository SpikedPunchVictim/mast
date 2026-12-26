// A fence opened on a list-item line is not seen; its closing fence then opens one that hides real headings.
import { project, mast, ask, show } from './lib.mjs';
const md='# Guide\n\n- ```bash\n  # install\n  npm i\n  ```\n\n## Usage\n\nzebra text\n\n```js\nrun()\n```\n\n## End\n';
const r=project({'g.md':md,'ok.md':md.replace('- ```bash','```bash')}); mast(r,'index');
for(const f of ['g.md','ok.md']){show(f,ask(r,'mast_outline',{paths:[f]}).outline ?? JSON.stringify(ask(r,'mast_outline',{paths:[f]})));show(f+' section Usage',JSON.stringify(ask(r,'mast_section',{file_path:f,heading:'Usage'})).slice(0,300))}
