// What listing the settings files costs when the project walk looks for them too.
// usage: walk.mjs <build> <repo>
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { statSync } from 'node:fs';
const [build, repo] = process.argv.slice(2);
const require = createRequire(join(build, 'package.json'));
const fg = require('fast-glob');
const load = (p) => import(pathToFileURL(join(build, 'dist', p)).href);
const { walkPatterns } = await load('indexer/scope.js');
const { resolveConfig } = await load('store/config.js');
const config = resolveConfig({ projectRoot: repo });
const base = walkPatterns(config.file_extensions, config.include_dot_dirs);
const names = ['tsconfig.json', 'package.json'];
const options = { cwd: repo, ignore: config.exclude_patterns, absolute: true, onlyFiles: true, followSymbolicLinks: false };
const isSettings = (p) => /\/(tsconfig|package)\.json$/.test(p);
let found = 0;
const variants = {
  'walk as it is': () => fg(base, options),
  'one more pattern each': () => fg([...base, ...names.map((n) => `**/${n}`)], options),
  'one pattern for both': () => fg([...base, `**/{${names.join(',')}}`], options),
  'all .json, filtered': () => fg([...base, '**/*.json'], options),
  'stat in every directory of a source file': async () => {
    const paths = await fg(base, options);
    const dirs = new Set();
    for (const p of paths) for (let d = dirname(p); d.length >= repo.length && !dirs.has(d); d = dirname(d)) dirs.add(d);
    return [...dirs].flatMap((d) => names.map((n) => `${d}/${n}`)).filter((p) => statSync(p, { throwIfNoEntry: false }) !== undefined);
  },
};
const times = Object.fromEntries(Object.keys(variants).map((k) => [k, []]));
const keys = Object.keys(variants);
for (let i = 0; i < 16; i++) for (const k of i % 2 ? keys : [...keys].reverse()) {
  const t = performance.now();
  const paths = await variants[k]();
  times[k].push(performance.now() - t);
  if (k !== 'walk as it is') found = paths.filter(isSettings).length;
  if (i === 2) console.log(`  ${k}: ${paths.filter(isSettings).length} settings files`);
}
for (const k of keys) { const a = times[k].slice(2).sort((x, y) => x - y); console.log(`${repo.split('/').pop()}: ${k}: median ${a[Math.floor(a.length / 2)].toFixed(1)} ms, fastest ${a[0].toFixed(1)} ms`); }
