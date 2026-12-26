import type { Holder } from './types';

// `const that = this` is the class's `this` wherever the constant is read, not
// only where the call is (R-20).
export class Service {
  holder: Holder = new Holder();
  own(): void {}

  inAFunction(): void { const that = this; function f() { that.own(); } f(); }
  inACallback(): void { const that = this; [1].forEach(function () { that.own(); }); }
  inAnObjectLiteral(): void { const that = this; const o = { get g() { that.holder.tool.run(); return 1; } }; void o.g; }

  // No edge: the constant is declared inside the function, whose `this` is its own.
  declaredInAFunction(): void { function f() { const that = this; that.own(); } f(); }
}
