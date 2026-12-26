# Repros from the second bug hunt of 2026-12-25 (D360 to D394)

Written by three reviewing agents, one per folder, on babd93c. Every row was seen to fail again before it was filed, with these
scripts or with other inputs.

`H=<folder> node <script>`, or `H=<folder> bash <script>` from inside `cli/`. `<folder>` holds:

- `build/`: what `npx tsc -p tsconfig.json --outDir <folder>/build/dist` makes, with `package.json` and `MAST_SPEC.md` copied and
  `node_modules` linked beside `dist`;
- `repo/`: a checkout of mast, for `eval-suite/workbench.mjs` and the helpers of the first hunt;
- `tmp/`: an empty folder. Scripts write only there.

| Rows | Script |
|---|---|
| D360 | `server/07-default-search.mjs`, `parse/f2-default-export.mjs` |
| D361, D379 | `server/06-exports-forms.mjs`, `parse/f4-exports.mjs` |
| D362 | `parse/f1-jsx-in-js.mjs` |
| D363, D366 | `cli/01-search.sh` |
| D364 | `cli/01-search.sh`, `parse/f6-non-ascii.mjs`, `parse/f6b-search.mjs` |
| D365, D383 | `server/01-inputs.mjs` |
| D367 | `server/08-const-enum.mjs` |
| D368 | `server/03-watch-move-permanent.mjs`, `server/02-watch-dirs.mjs` |
| D369, D370, D371 | `parse/f3-checker.mjs` |
| D372 | `parse/f7-namespace-blocks.mjs` |
| D373 | `parse/f5-cast-type.mjs` |
| D374 | `cli/07-server2.mjs` |
| D375, D382 | `server/04-config-damage.mjs` |
| D376, D377, D378, D385, D391 | `cli/02-files.sh` |
| D380 | `parse/f8-md-list-fence.mjs` |
| D381 | `parse/f10-syntax-error.mjs`, `parse/f11-static-far.mjs` |
| D384 | `server/11-config-values.mjs`, `server/12-ext-watch.mjs`; the first takes over a minute and 4 GB |
| D386, D389, D392 | `cli/05-misc.sh` |
| D387 | `cli/09-metrics-race.mjs` |
| D388, D393 | `cli/03-metrics.sh`, `cli/04-metrics-seeded.sh` |
| D390 | `server/09-outside-and-files.mjs` |
| D394 | `server/13-misc.mjs` |

`parse/oracle.mjs` compares mast's verified callers with the TypeScript compiler's over a file of small projects, and
`parse/gen.mjs` writes random ones.
