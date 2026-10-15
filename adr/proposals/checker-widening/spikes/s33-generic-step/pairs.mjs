// Writes one line per classified pair from the classifier's per-project outputs.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [scratch, out] = process.argv.slice(2);
const seen = new Set(); const lines = [];
for (const f of readdirSync(scratch).filter((n) => n.endsWith('.out.json')).sort()) {
  for (const r of JSON.parse(readFileSync(join(scratch, f), 'utf8')).records) {
    if (seen.has(r.pair)) continue; seen.add(r.pair); lines.push(JSON.stringify(r));
  }
}
writeFileSync(out, lines.join('\n') + '\n'); console.log(lines.length);
