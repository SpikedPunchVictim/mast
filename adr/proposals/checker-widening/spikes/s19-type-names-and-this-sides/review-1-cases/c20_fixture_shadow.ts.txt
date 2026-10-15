// A type name is read where it is written: a type parameter, or a class
// declared in a function, is not the top-level `Store` (D169).
export class Store {
  get(k: string): string {
    return k;
  }
}

type Getter = { get(k: string): number };

export function plain(s: Store): void {
  s.get('a');
}

export function generic<Store extends Getter>(s: Store): void {
  s.get('a');
}

export function nested(): void {
  class Store {
    get(k: string): number {
      return k.length;
    }
  }
  const read = (s: Store): void => {
    s.get('a');
  };
  read(new Store());
}

export class Box<Store extends Getter> {
  constructor(private readonly held: Store) {}
  read(): void {
    this.held.get('a');
  }
  given(s: Store): void {
    s.get('a');
  }
}
