# Repros from the bug hunt of 2026-12-25 (D349 to D355)

Written by the reviewing agent and run again before the rows were filed, on a build of ce76399.
`TMPDIR=<empty folder> BUILD=<build> node <script>`; a build is what `npx tsc -p tsconfig.json --outDir <folder>/dist` makes,
with `package.json` copied and `node_modules` linked beside `dist`.

| Row | Script |
|---|---|
| D349 | `par2.mjs <rounds> <processes> <edit meanwhile, 0 or 1>`; `order.mjs` fixes the order, and needs a build that calls `globalThis.__at` with `compared` after the unchanged-file check, `written` after the writes and `caller cleared` after a linked batch |
| D350 | `recreate.mjs`, `recreate2.mjs` |
| D351 | `tsconfig.mjs`, `tsconfig2.mjs` |
| D352 | `lead1d.mjs`, `lead1c.mjs` |
| D353 | `lead1c.mjs` |
| D354 | `augment.mjs` |
| D355 | `hooks.mjs` |
