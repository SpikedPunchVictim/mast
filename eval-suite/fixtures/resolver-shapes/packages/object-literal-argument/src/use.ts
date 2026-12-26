import type { Tool } from './types';
import type { RemoteOptions } from './remote';
import { configured, configuredInline, configuredThrough } from './remote';

// A function written as a property of an argument object literal takes what
// the declaration writes for that property's parameter (O). The type literal
// is the only place the property's name and type are written.
function configure(opts: { onReady: (t: Tool) => void }): void {
  void opts;
}

function optional(opts: { onReady?: (t: Tool) => void }): void {
  void opts;
}

function twoProperties(opts: { count: number; onReady: (t: Tool) => void }): void {
  void opts;
}

export function fromAnObjectLiteral(): void {
  configure({ onReady: (t) => t.run() });
}

export function anOptionalProperty(): void {
  optional({ onReady: (t) => t.run() });
}

export function amongOtherProperties(): void {
  twoProperties({ count: 1, onReady: (t) => t.run() });
}

export function aFunctionExpression(): void {
  configure({
    onReady: function (t) {
      t.run();
    },
  });
}

// A named type and an intersection, in this file.
interface LocalOptions {
  onReady: (t: Tool) => void;
}
type LocalAlias = { onReady: (t: Tool) => void };
function localInterface(options: LocalOptions): void {
  void options;
}
function localAlias(options: LocalAlias): void {
  void options;
}
function localIntersection(options: { count: number } & { onReady: (t: Tool) => void }): void {
  void options;
}

export function throughAnInterface(): void {
  localInterface({ onReady: (t) => t.run() });
}

export function throughAnAlias(): void {
  localAlias({ onReady: (t) => t.run() });
}

export function throughAnIntersection(): void {
  localIntersection({ count: 1, onReady: (t) => t.run() });
}

// A named type, an inline literal and an intersection declared in another file.
export function throughARemoteNamed(): void {
  configured({ onReady: (t) => t.run() });
}

export function throughARemoteInline(): void {
  configuredInline({ onReady: (t) => t.run() });
}

export function throughARemoteIntersection(): void {
  configuredThrough({ count: 1, onReady: (t) => t.run() });
}
