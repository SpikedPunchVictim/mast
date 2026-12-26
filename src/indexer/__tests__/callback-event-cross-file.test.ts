import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  editFile,
  expectEdges,
  expectGraphEqualsFullIndex,
  indexFull,
  indexIncremental,
  makeProject,
  writeFiles,
} from './graph-fixture.js';

// ---------------------------------------------------------------------------
// R-22 (L7-E), the cross-file half. An `Event<X>` member declared in another
// file hands its listener one `X`:
//
//   // service.ts
//   onEvent!: Event<Local>;
//   // use.ts
//   service.onEvent((e) => e.run())
//
// `e` is a `Local` of the *declaring* file's scope, so the call is placed only
// if that file's `Event<X>` members are stored. The s68 split measured 436
// such pairs on vscode — 88.6% of the class.
// ---------------------------------------------------------------------------

const EVENT = `export interface Event<T> { (listener: (e: T) => void): void; }
`;

const TYPES = `export class Tool { run(): void {} }
export class Other { run(): void {} }
`;

const SERVICE = `import type { Event } from './event.js';
export class Local { run(): void {} }
export class Service {
  onEvent!: Event<Local>;
  notify(cb: () => void): void { cb(); }
}
export interface Widget { onAction: Event<Local>; }
`;

describe('an Event<X> listener declared in another file (R-22)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeProject('callback-event-cross-file');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('takes the type argument the declaring file writes', async () => {
    writeFiles(dir, {
      'src/event.ts': EVENT,
      'src/types.ts': TYPES,
      'src/service.ts': SERVICE,
      'src/use.ts': `import type { Other } from './types.js';
import type { Service, Widget } from './service.js';

export function viaParameter(service: Service): void { service.onEvent((e) => e.run()); }
export class Holder {
  constructor(private readonly service: Service) {}
  each(): void { this.service.onEvent((e) => e.run()); }
}
export function viaInterface(w: Widget): void { w.onAction((e) => e.run()); }
export function aFunctionExpression(service: Service): void { service.onEvent(function (e) { e.run(); }); }

// Its own annotation wins over the type argument.
export function anAnnotation(service: Service): void { service.onEvent((e: Other) => e.run()); }
`,
    });

    await expectEdges(
      dir,
      [
        'POTENTIAL_CALL src/use.ts:Holder.each -> src/service.ts:Local.run',
        'POTENTIAL_CALL src/use.ts:aFunctionExpression -> src/service.ts:Local.run',
        'POTENTIAL_CALL src/use.ts:anAnnotation -> src/types.ts:Other.run',
        'POTENTIAL_CALL src/use.ts:viaInterface -> src/service.ts:Local.run',
        'POTENTIAL_CALL src/use.ts:viaParameter -> src/service.ts:Local.run',
      ],
      ['POTENTIAL_CALL'],
    );
  });

  it('stores no edge where the member is not Event<X> or names several types', async () => {
    writeFiles(dir, {
      'src/event.ts': EVENT,
      'src/types.ts': TYPES,
      'src/service.ts': `import type { Event } from './event.js';
import type { Other, Tool } from './types.js';
export class Service {
  onEvent!: Event<Tool | Other>;
  notify(cb: () => void): void { cb(); }
}
`,
      'src/use.ts': `import type { Service } from './service.js';
export function aUnion(service: Service): void { service.onEvent((e) => e.run()); }
export function aNonEvent(service: Service): void { service.notify((n) => n.toFixed()); }
`,
    });

    await expectEdges(
      dir,
      ['POTENTIAL_CALL src/use.ts:aNonEvent -> src/service.ts:Service.notify'],
      ['POTENTIAL_CALL'],
    );
  });

  it('is placed again when the declaring file changes the type argument', async () => {
    // Through a barrel: the caller has no edge into `service.ts`, so the only
    // way the repair finds it is the owner row the callback edge read.
    writeFiles(dir, {
      'src/event.ts': EVENT,
      'src/types.ts': TYPES,
      'src/service.ts': `import type { Event } from './event.js';
import type { Tool } from './types.js';
export class Service { onEvent!: Event<Tool>; }
`,
      'src/index.ts': `export { Service } from './service.js';
`,
      'src/use.ts': `import type { Service } from './index.js';
export function viaParameter(service: Service): void { service.onEvent((e) => e.run()); }
`,
    });
    await indexFull(dir);

    editFile(
      dir,
      'src/service.ts',
      `import type { Event } from './event.js';
import type { Other } from './types.js';
export class Service { onEvent!: Event<Other>; }
`,
    );
    await indexIncremental(dir);
    await expectGraphEqualsFullIndex(dir);
  });
});
