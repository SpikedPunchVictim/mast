export class Tool { run(): void {} }
export class Holder { tool = new Tool(); }

export function make(): Tool { return new Tool(); }
export async function later(): Promise<Tool> { return new Tool(); }
export const holder = (): Holder => new Holder();
export function inferred() { return new Tool(); }

export const shared = new Tool();
export const typed: Holder = new Holder();
export const fromACall = make();
