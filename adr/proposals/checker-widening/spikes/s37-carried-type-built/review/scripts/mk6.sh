#!/bin/sh
# builds the base project for incremental runs into $1 and full-indexes it
S=<scratch>
rm -rf "$1"; mkdir -p "$1/src"; cd "$1" || exit 1
cp $S/p1/tsconfig.json .
cat > src/lib.ts <<'X'
export interface Ref<T> { type: T }
export interface Ref2<T> { type2: T }
export function make<T>(id: string): Ref<T> { return id as never; }
export function get<T>(id: Ref<T>): T { return id as never; }
X
cat > src/types.ts <<'X'
export interface A { read(): void }
export interface B { read(): void }
X
printf "export * from './lib';\n" > src/makers.ts
printf "export * from './types';\n" > src/typesBarrel.ts
cat > src/consts.ts <<'X'
import { make } from './makers';
import type { A } from './typesBarrel';
export const RA = make<A>('a');
X
printf "export * from './consts';\n" > src/deep.ts
printf "export * from './deep';\n" > src/mid.ts
printf "export * from './mid';\n" > src/barrel.ts
cat > src/use.ts <<'X'
import { get } from './lib';
import { RA } from './barrel';
export function u(): void { get(RA).read(); }
X
node <repo>/dist/cli/index.js init . 2>&1 | tail -1
