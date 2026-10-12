// What a field, a parameter property or a parameter holds when its declaration says so
// without one plain type name (checker-widening s20).
import { Other, Store } from './store';

function make(): Store { return new Store(); }

export class Box<T extends Store> {
  private made = new Store();
  static shared = new Store();
  private maybe: Store | null = null;
  private later: Store | undefined;
  private annotated: Other = new Other();
  private fromCall = make();
  private either: Store | Other = new Store();
  private theClass: typeof Store = Store;

  constructor(readonly given: Store, private kept: Other, private readonly held: T, plain: (Store) | undefined) {
    kept.get('a');
    plain?.get('b');
  }

  viaMade(): string { return this.made.get('a'); }
  static viaShared(): string { return this.shared.get('a'); }
  viaMaybe(): string | undefined { return this.maybe?.get('a'); }
  viaLater(): string | undefined { return this.later?.get('a'); }
  viaAnnotated(): number { return this.annotated.get('a'); }
  viaGiven(): string { return this.given.get('a'); }
  viaHeld(): string { return this.held.get('a'); }
  viaParam(s: Store | undefined): string | undefined { return s?.get('a'); }
  viaNested(): void { const f = (s: Store | null): void => { s?.get('a'); }; f(null); }
  // No edge is stored for these two; the compiler has each.
  viaCall(): string { return this.fromCall.get('a'); }
  viaClass(): number { return this.theClass.open(); }
  // A union of two classes that each declare the method: an edge to each, marked as one of two.
  viaEither(): string | number { return this.either.get('a'); }
}

export function constrained<T extends Store>(s: T): string { return s.get('a'); }
