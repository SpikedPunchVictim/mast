import type { Tool } from './types';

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
