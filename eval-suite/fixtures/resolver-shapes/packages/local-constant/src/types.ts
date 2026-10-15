export class Tool { run(): void {} }
export class Holder {
  tool: Tool = new Tool();
  make(): Tool { return this.tool; }
  later(): Promise<Tool> { return Promise.resolve(this.tool); }
}
export interface Context { holder: Holder }
