// A generic type that carries a type, a function that makes a value of it for a type
// argument written at the call, and functions that give back what such a value carries.
export interface ServiceIdentifier<T> { (...args: unknown[]): void; type: T }
export function createDecorator<T>(id: string): ServiceIdentifier<T> {
  const decorator = (): void => {};
  return Object.assign(decorator, { id }) as unknown as ServiceIdentifier<T>;
}
export interface ServicesAccessor { get<T>(id: ServiceIdentifier<T>): T }

// The same with a second, defaulted parameter, and a function with a constraint of its own.
export interface ApiRef<T, TId extends string = string> { readonly id: TId; readonly T: T }
export function createApiRef<T>(config: { id: string }): ApiRef<T> { return config as unknown as ApiRef<T>; }
export function useApi<T extends object>(ref: ApiRef<T>): T { return ref.T; }

// An alias. The compiler infers through this one, and not through every alias (D195), so none is read.
export type Tag<T> = { readonly tag: string };
export function createTag<T>(tag: string): Tag<T> { return { tag }; }
export function useTag<T>(tag: Tag<T>): T { return tag as unknown as T; }
