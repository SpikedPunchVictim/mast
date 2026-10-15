import { Tool } from './tool';
import * as ns from './tool';

class Local { run(): void {} }

export function imported(): Tool { return new Tool('a').build(); }
export function inherited(): string { return new Tool('a').describe(); }
export function parenthesized(): Tool { return (new Tool('a')).build(); }
export function sameFile(): void { new Local().run(); }

// No edge for these: the class is named through a namespace, or is a parameter.
export function throughNamespace(): Tool { return new ns.Tool('a').build(); }
export function parameter(Tool: new (n: string) => { build(): void }): void { new Tool('a').build(); }
// `.build()` has its edge. What it returns is not read, so `.describe()` after it has none:
// the pair to `Base.describe` is lacking by design, until chains are read.
export function describedAfter(): string { return new Tool('a').build().describe(); }
