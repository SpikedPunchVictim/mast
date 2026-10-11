export class Tool { run(): void {} }
export class Other extends Tool { override run(): void {} }
export class Deferred {
  then(done: (value: Other) => void): void { done(new Other()); }
  run(): void {}
}
export interface Ctr { run(): void }
export declare const Ctr: { new (): Other };
