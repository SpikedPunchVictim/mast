export class Tool { run(): void {} }
export interface Port { open(): void }
export class Base { readonly tool: Tool = new Tool(); }
export class Holder extends Base {
  static shared: Holder;
  made = new Tool();
  either: Tool | Port = new Tool();
  list: Tool[] = [];
  constructor(readonly port: Port, private readonly maybe: Tool | undefined) { super(); }
  get current(): Tool { return this.tool; }
  make(): Tool { return this.tool; }
  later(): Promise<Tool> { return Promise.resolve(this.tool); }
  self(): this { return this; }
  static create(c: Context): Holder { return c.holder; }
  inferred() { return this.tool; }
  viaThis(): void { this.maybe?.run(); }
}
export interface Context { holder: Holder; port: Port }
