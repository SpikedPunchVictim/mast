import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectEdges, makeProject, writeFiles } from './graph-fixture.js';

// ---------------------------------------------------------------------------
// R-22 (L7-E). A member declared `Event<X>` is callable with a listener, and
// the listener's parameter is one `X`:
//
//   onEvent!: Event<Tool>;  …  this.onEvent((e) => e.run())
//
// `DeclaredType` keeps the head name (`Event`) and drops the type argument, so
// the listener's parameter had no type. The s68 diagnosis measured 492 such
// pairs, all with an outer receiver that resolves.
// ---------------------------------------------------------------------------

const TYPES = `export class Tool { run(): void {} }
export class Other { run(): void {} }
`;

const EVENT = `export interface Event<T> { (listener: (e: T) => void): void; }
`;

describe('an Event<X> listener parameter (R-22)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('callback-event');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes the type argument of the Event the member is declared with', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Other, Tool } from './types.js';
${EVENT}
export class Emitter {
  onEvent!: Event<Tool>;
  each(): void { this.onEvent((e) => e.run()); }
}

export function viaReceiver(emitter: Emitter): void { emitter.onEvent((e) => e.run()); }

interface Widget { onAction: Event<Tool>; }
export function viaInterface(w: Widget): void { w.onAction((e) => e.run()); }

export class WithProperty {
  constructor(private readonly onOpen: Event<Tool>) {}
  each(): void { this.onOpen((e) => e.run()); }
}

export function aFunctionExpression(emitter: Emitter): void { emitter.onEvent(function (e) { e.run(); }); }

// Its own annotation wins over the type argument.
export function anAnnotation(emitter: Emitter): void { emitter.onEvent((e: Other) => e.run()); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:Emitter.each -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:WithProperty.each -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:aFunctionExpression -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:anAnnotation -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:viaInterface -> src/types.ts:Tool.run',
        'POTENTIAL_CALL src/use.ts:viaReceiver -> src/types.ts:Tool.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the member is not an Event<X> naming one class', async () => {
    writeFiles(dir, {
      'src/types.ts': TYPES,
      'src/use.ts': `import type { Tool } from './types.js';
${EVENT}
export interface Signal<T> { (listener: (e: T) => void): void; }

export class Emitter {
  // Another generic type names no listener type here.
  onSignal!: Signal<Tool>;
  // A union of types names no one class.
  onEither!: Event<Tool | { run(): void }>;
  // Written with no type argument, nothing says what the listener gets.
  onAny!: Event<unknown>;
  // An array of one class is not one class.
  onList!: Event<Tool[]>;

  each(): void {
    this.onSignal((e) => e.run());
    this.onEither((e) => e.run());
    this.onAny((e) => e.run());
    this.onList((e) => e.run());
  }
}
`,
    });

    await expectEdges(dir, [], ['POTENTIAL_CALL']);
  });
});
