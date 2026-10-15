// Throwaway (M7 spike): dump two index state dirs as replay-check's lines and diff them.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { linesOf, diffDumps } from '<mast>/eval-suite/replay-check.mjs';
const dist = process.argv[2];
const { openDatabase, sql } = await import(pathToFileURL(join(dist, 'graph/db.js')).href);
async function dump(stateDir) {
  const db = openDatabase(stateDir);
  try {
    const q = async (s) => (await s.execute(db)).rows;
    const edges = await q(sql`SELECT e.edge_type AS t, COALESCE(e.resolution, '') AS r, ff.path AS fp, fs.name AS fn, fs.line AS fl, tf.path AS tp, ts.name AS tn, ts.line AS tl, e.call_line AS cl, e.context AS cx FROM edges e JOIN symbols fs ON fs.id = e.from_id JOIN files ff ON ff.id = fs.file_id JOIN symbols ts ON ts.id = e.to_id JOIN files tf ON tf.id = ts.file_id WHERE COALESCE(e.resolution, '') != 'checker'`);
    const stars = await q(sql`SELECT a.path AS f, b.path AS t FROM re_export_files x JOIN files a ON a.id = x.from_file_id JOIN files b ON b.id = x.to_file_id`);
    const imports = await q(sql`SELECT f.path AS f, i.module AS m, i.symbols AS s, i.is_external AS x, COALESCE(i.resolved_path, '') AS p, i.aliases AS a, i.exported_as AS ea FROM imports i JOIN files f ON f.id = i.file_id`);
    const symbols = await q(sql`SELECT s.kind AS k, f.path AS p, s.name AS n, s.line AS l, s.is_exported AS x, s.declaration_hash AS d, s.body_hash AS b FROM symbols s JOIN files f ON f.id = s.file_id`);
    const reexportAliases = await q(sql`SELECT f.path AS f, a.exported_name AS e, a.source_name AS s FROM reexport_aliases a JOIN files f ON f.id = a.file_id`);
    const unresolvedStars = await q(sql`SELECT f.path AS f, u.module AS m FROM star_reexport_unresolved u JOIN files f ON f.id = u.file_id`);
    const chunks = await q(sql`SELECT file_path AS f, start_line AS sl, end_line AS el, chunk_type AS t, symbol_name AS n, parent_symbol AS pn, is_exported AS x, content AS c FROM chunks`);
    return linesOf({ edges, stars, imports, symbols, reexportAliases, unresolvedStars, chunks });
  } finally { await db.destroy(); }
}
const [a, b] = [await dump(process.argv[3]), await dump(process.argv[4])];
const { missing, extra } = diffDumps(a, b);
console.log(`lines A ${a.length} B ${b.length} | in B not A (missing) ${missing.length} | in A not B (extra) ${extra.length}`);
for (const l of [...missing.slice(0, 5), ...extra.slice(0, 5)]) console.log('  ' + l.slice(0, 200));
