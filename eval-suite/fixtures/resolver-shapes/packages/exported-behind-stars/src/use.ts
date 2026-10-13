import { made as behindAStar, Shape } from './barrel';
import { made as twoStarsDeep } from './top';
import { made as anObjectInFront } from './own-object';
import { made as aCallInFront } from './own-call';
import { make as aMakerInFront } from './own-maker';
import { deferred, viaCtr } from './constants';
import { make } from './makers';

// A constant read through one `export *`, and through two.
export function throughAStar(): void { behindAStar.run(); }
export function throughTwoStars(): void { twoStarsDeep.run(); }

// D189: the barrel declares the name itself. No edge to `Tool.run` for any of these.
export function ownObject(): void { anObjectInFront.tool.run(); }
export function ownCall(): void { aCallInFront.run(); }
export function ownMaker(): void { aMakerInFront().run(); }

// No edge, by design: the name is a type as well, and the type's row is what is found.
export function alsoAType(): void { Shape.run(); }
export function theType(shape: Shape): void { shape.extra(); }

// Known to differ from the compiler, and kept here so the card shows them.
// D192: the compiler picks the overload `augment.ts` adds, which returns an `Other`.
export function augmented(): void { make(1).run(); }
// D185: awaiting a value with a `then` gives what the `then` passes on.
export async function awaitedThenable(): Promise<void> { (await deferred).run(); }
// D193: the constant `Ctr` constructs an `Other`. The interface `Ctr` was what was read; no edge since D206.
export function interfaceConstructor(): void { viaCtr.run(); }
