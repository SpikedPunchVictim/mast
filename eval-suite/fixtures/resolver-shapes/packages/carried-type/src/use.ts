import type { ServicesAccessor } from './services';
import { useApi, useTag } from './services';
import { Impl, ITool, annotated, apiRef, extendedRef, implRef, tagged } from './types';

// `get<T>(id: ServiceIdentifier<T>): T` given `createDecorator<X>(…)`: the call returns `X`.
export function chained(accessor: ServicesAccessor): void { accessor.get(ITool).run(); }
export function aConstant(accessor: ServicesAccessor): void { const tool = accessor.get(ITool); tool.run(); }
export function namedAsNothing(accessor: ServicesAccessor): void { accessor.get(implRef).run(); }
export function inherited(accessor: ServicesAccessor): void { accessor.get(extendedRef).run(); }
export function aFunction(): void { useApi(apiRef).run(); }
export class Command {
  constructor(private readonly accessor: ServicesAccessor) {}
  go(): void { this.accessor.get(ITool).run(); }
}

// No edge for these, by design.
// The generic type is an alias.
export function anAlias(): void { useTag(tagged).run(); }
// The constant has an annotation, which is not read.
export function anAnnotation(accessor: ServicesAccessor): void { accessor.get(annotated).run(); }
// A cast between the call and the method.
export function aCast(accessor: ServicesAccessor): void { (accessor.get(ITool) as Impl).run(); }
// A parameter with no annotation: what `accessor` is comes from the function it is given to.
export function inACallback(run: (fn: (accessor: ServicesAccessor) => void) => void): void {
  run((accessor) => { accessor.get(ITool).run(); });
}
