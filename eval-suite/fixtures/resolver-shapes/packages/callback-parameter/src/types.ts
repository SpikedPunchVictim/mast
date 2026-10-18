export class Tool {
  run(): void {}
}

export class Other {
  run(): void {}
}

export class Holder {
  tool: Tool = new Tool();
}
