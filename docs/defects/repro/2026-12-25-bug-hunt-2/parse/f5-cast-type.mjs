// WRONG verified caller: `const x = e as Name` where Name is a type parameter, or a type declared in the function.
import { project, mast, ask, show } from './lib.mjs';
const r=project({'entity.ts':'export class Entity { save() { return 1; } }\nexport class Draft { save() { return 2; } }\n',
'use.ts':`import { Entity, Draft } from './entity';
export function store<Entity extends Draft>(raw: unknown) {
  const item = raw as Entity;
  return item.save();
}
export function annotated<Entity extends Draft>(raw: Entity) {
  return raw.save();
}
export function localAlias(raw: unknown) {
  type Entity = Draft;
  const item = raw as Entity;
  return item.save();
}
export const keep = Entity;
`});
mast(r,'index'); for(const s of ['Entity.save','Draft.save']) show(s,JSON.stringify(ask(r,'mast_callers',{symbol:s})));
