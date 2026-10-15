export class Base { describe(): string { return ''; } }
export class Tool extends Base {
  constructor(readonly name: string) { super(); }
  build(): Tool { return this; }
}
