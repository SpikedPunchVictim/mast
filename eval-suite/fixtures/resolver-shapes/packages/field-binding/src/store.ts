export class Store {
  get(k: string): string { return k; }
  static open(): number { return 1; }
}
export class Other {
  get(k: string): number { return k.length; }
}
