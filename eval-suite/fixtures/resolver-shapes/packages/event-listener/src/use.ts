import type { Event, Tool } from './types';
import type { RemoteEmitter, RemoteWidget } from './remote';

// A member declared `Event<X>` hands the listener one `X` (R-22). `DeclaredType`
// keeps the head name and drops the type argument, so the listener's parameter
// had no type until the argument was read from the member's own annotation.
export class Emitter {
  onEvent!: Event<Tool>;
  each(): void {
    this.onEvent((e) => e.run());
  }
}

export function viaReceiver(emitter: Emitter): void {
  emitter.onEvent((e) => e.run());
}

export interface Widget {
  onAction: Event<Tool>;
}

export function viaInterface(w: Widget): void {
  w.onAction((e) => e.run());
}

export class WithProperty {
  constructor(private readonly onOpen: Event<Tool>) {}
  each(): void {
    this.onOpen((e) => e.run());
  }
}

export function aFunctionExpression(emitter: Emitter): void {
  emitter.onEvent(function (e) {
    e.run();
  });
}

// The member and its `Event<X>` are declared in another file.
export function viaAnotherFile(emitter: RemoteEmitter): void {
  emitter.onEvent((e) => e.run());
}

export function viaAnotherFileInterface(w: RemoteWidget): void {
  w.onAction((e) => e.run());
}
