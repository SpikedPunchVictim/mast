export class Tool {
  run(): void {}
  static run(): void {}
}

export class Sharper extends Tool {
  override run(): void {}
}

export class Plain extends Tool {}

export abstract class Service {
  abstract run(): void;
}

export class Logger {
  run(): void {}
}
