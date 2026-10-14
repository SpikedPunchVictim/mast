import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// An intersection is read by its first part that names a class, which is right
// for a member only that part declares. A part after it may type a member
// again, and `Omit<X, 'm'>` / `Pick<X, …>` is not the class it wraps for every
// member. `{ tool: any }` makes the member `any` and `{ tool: Other }` makes it
// `Tool & Other`, which the compiler calls by `Tool`'s method. The type is read
// as one class, with no member to ask, so where a member may be gone or
// nothing it is read as none: better no edge than a wrong one (D187).
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other { run(): void {} }
export class Holder { tool!: Tool; name!: string; }
export interface Extra { tool: Other }
export class Own {
  omitted!: Omit<Holder, 'tool'> & { tool: Other };
  picked!: Pick<Holder, 'name'> & { tool: Other };
  anyTyped!: Holder & { tool: any };
  named!: Holder & Extra;
  plain!: Holder;
}
`;
const RUN = 'src/types.ts:Tool.run';

describe('a call on a value typed with an intersection that types a member again (D187)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('intersection-retyped-member-edges');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads no class out of a parameter, a constant, a field or `this` typed so', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Holder, Other, Own, Extra } from './types.js';
export function omitParam(x: Omit<Holder, 'tool'> & { tool: Other }): void { x.tool.run(); }
export function pickParam(x: Pick<Holder, 'name'> & { tool: Other }): void { x.tool.run(); }
export function anyParam(x: Holder & { tool: any }): void { x.tool.run(); }
export function neverParam(x: Holder & { tool: never }): void { x.tool.run(); }
export function wrappedOmit(x: Readonly<Omit<Holder, 'tool'>> & { tool: Other }): void { x.tool.run(); }
export function parenthesised(x: (Omit<Holder, 'tool'> & { tool: Other })): void { x.tool.run(); }
export function threeParts(x: Omit<Holder, 'tool'> & { tool: Other } & { more: number }): void { x.tool.run(); }
export function aConstant(x: Omit<Holder, 'tool'> & { tool: Other }): void { const t = x.tool; t.run(); }
export function fromOmitted(o: Own): void { o.omitted.tool.run(); }
export function fromPicked(o: Own): void { o.picked.tool.run(); }
export function fromAny(o: Own): void { o.anyTyped.tool.run(); }
export function withThis(this: Omit<Holder, 'tool'> & { tool: Other }): void { this.tool.run(); }
export class User {
  omitted!: Omit<Holder, 'tool'> & { tool: Other };
  anyTyped!: Holder & { tool: any };
  constructor(readonly param: Omit<Holder, 'tool'> & { tool: Other }) {}
  viaField(): void { this.omitted.tool.run(); this.anyTyped.tool.run(); }
  viaParameterProperty(): void { this.param.tool.run(); }
}
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });

  it('still reads the class where no part types a member again', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Holder, Own, Extra } from './types.js';
export function plain(x: Holder): void { x.tool.run(); }
export function named(x: Holder & Extra): void { x.tool.run(); }
// Tool & Other: the compiler takes the first class's method, as for a method both declare (D182).
export function retyped(x: Holder & { tool: Other }): void { x.tool.run(); }
export function omitAlone(x: Omit<Holder, 'name'>): void { x.tool.run(); }
export function fromNamed(o: Own): void { o.named.tool.run(); }
export function fromPlain(o: Own): void { o.plain.tool.run(); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:fromNamed -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:fromPlain -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:named -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:omitAlone -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:plain -> ' + RUN,
        'POTENTIAL_CALL src/use.ts:retyped -> ' + RUN,
      ],
      ['POTENTIAL_CALL'],
    );
  });
});
