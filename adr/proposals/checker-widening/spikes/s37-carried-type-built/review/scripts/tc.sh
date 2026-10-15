#!/bin/sh
# typecheck project in cwd with repo typescript
node <repo>/node_modules/typescript/bin/tsc -p . --noEmit --pretty false
echo "tsc exit $?"
