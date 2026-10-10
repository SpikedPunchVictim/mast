// What the type of a `this` parameter says of the class and its side (D171).
export class Holder<T> {
  constructor(public inner: T) {}
  held(): void {}
}

export class Model {
  static onClass(): void {}
  onInstance(): void {}
  // an instance of the class, in a static
  static viaInstanceType(this: InstanceType<typeof Model>): void {
    this.onInstance();
  }
  static viaInstance(this: Model): void {
    this.onInstance();
  }
  // the class, in an instance method
  viaCtor(this: typeof Model): void {
    this.onClass();
  }
  // another class, which only holds this one
  static wrapped(this: Holder<typeof Model>): void {
    this.held();
  }
}

export function onCtor(this: typeof Model): void {
  this.onClass();
}

export function onReadonly(this: Readonly<Model>): void {
  this.onInstance();
}

// A field is the class's or an instance's, and `this.repo` is read on the
// side `this` is (D172).
export class A {
  x(): void {}
}
export class B {
  x(): void {}
}
export class Fields {
  repo: B = new B();
  static repo: A = new A();
  // a static field's initializer has the class for its `this`
  static made = (): void => this.repo.x();
  static onClass(): void {
    this.repo.x();
  }
  viaCtor(this: typeof Fields): void {
    this.repo.x();
  }
  static viaInstance(this: Fields): void {
    this.repo.x();
  }
  plain(): void {
    this.repo.x();
  }
}

// What the first cut of D171 lost or got wrong, by review.
export interface Mixin {
  onInstance(): void;
}
export class Shapes {
  onInstance(): void {}
  wrapped(this: Readonly<this>): void {
    this.onInstance();
  }
  picked(this: Pick<Shapes, 'onInstance'>): void {
    this.onInstance();
  }
  optional(this: Shapes | undefined): void {
    this?.onInstance();
  }
  // the compiler reads a method both declare from the first
  mixed(this: Mixin & Shapes): void {
    this.onInstance();
  }
  // `Record` has no method to read
  loose(this: Record<string, unknown> & Shapes): void {
    this.onInstance();
  }
}
