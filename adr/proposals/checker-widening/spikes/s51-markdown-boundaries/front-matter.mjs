// Files whose line 1 is `---` with a closing `---`: region size, and any `#` line inside it, so a thematic break read as front matter shows.
import { readFileSync } from 'node:fs'; import { execSync } from 'node:child_process';
for (const root of process.argv.slice(2)) {
  const files = execSync(`find ${root} -name '*.md' -not -path '*/node_modules/*' -not -path '*/.git/*'`, { maxBuffer: 1 << 28 }).toString().split('\n').filter(Boolean);
  let fm = 0, unclosed = 0; const odd = [];
  for (const f of files) { const l = readFileSync(f, 'utf8').split('\n'); if (!/^---\s*$/.test(l[0])) continue;
    const end = l.findIndex((x, i) => i > 0 && /^---\s*$/.test(x)); if (end < 0) { unclosed++; continue; } fm++;
    const region = l.slice(1, end); const hashes = region.filter((x) => /^#{1,6}\s/.test(x)).length; const nonYaml = region.filter((x) => x.trim() !== '' && !/^(\s|#|-|[\w"'.-]+\s*:)/.test(x)).length;
    if (hashes > 0 || nonYaml > 0 || end > 40) odd.push(`${f.slice(root.length + 1)} lines ${end + 1} hash ${hashes} nonYaml ${nonYaml}`); }
  console.log(root.split('/').pop(), 'md', files.length, 'front matter', fm, 'line-1 --- unclosed', unclosed, 'odd', odd.length); for (const o of odd.slice(0, 12)) console.log('   ', o);
}
