import { Container, make } from './di';
import { Logger, Plain, Service, Sharper, Tool } from './types';

// `get<T>(type: ServiceIdentifier<T>): T`: the call returns what the class written constructs.
export function chained(): void { Container.get(Tool).run(); }
export function aConstant(): void { const tool = Container.get(Tool); tool.run(); }
export function aClassBelow(): void { Container.get(Sharper).run(); }
export function inherited(): void { Container.get(Plain).run(); }
export function anAbstractClass(): void { Container.get(Service).run(); }
export function aFunction(): void { make(Tool).run(); }

// No edge for these, by design.
// The type argument is written, and says a class above the one given.
export function typeArgumentWritten(): void { Container.get<Tool>(Sharper).run(); }
// A local that holds the class.
export function aLocal(): void { const type = Sharper; Container.get(type).run(); }
// A parameter that holds a class.
export function aParameter(type: typeof Sharper): void { Container.get(type).run(); }
// The fallback is read for `T` too.
export function withAFallback(): void { Container.orElse(Sharper, new Tool()).run(); }
// A field with no annotation, set from the call.
export class Command {
  protected readonly logger = Container.get(Logger);
  go(): void { this.logger.run(); }
}

// The class itself comes back: `run` is its static method.
export function theClassItself(): void { Container.itself(Tool).run(); }
