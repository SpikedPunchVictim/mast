export class Tool {
  run(): void {}
}

export class Other {
  run(): void {}
}

export interface Event<T> {
  (listener: (e: T) => void): void;
}
