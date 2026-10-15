export type Constructable<T = unknown> = new (...args: any[]) => T;
export type AbstractConstructable<T = unknown> = abstract new (...args: unknown[]) => T;
export type ServiceIdentifier<T = unknown> = Constructable<T> | AbstractConstructable<T>;

export class ContainerClass {
  private readonly made = new Map<ServiceIdentifier, unknown>();

  /** Returns what the class it is given constructs. */
  get<T>(type: ServiceIdentifier<T>): T {
    return this.made.get(type) as T;
  }

  /** Returns the class it is given, which is no instance of it. */
  itself<T>(value: T): T {
    return value;
  }

  /** `T` is written twice: the second argument is read for it as well. */
  orElse<T>(type: ServiceIdentifier<T>, fallback: T): T {
    return (this.made.get(type) as T | undefined) ?? fallback;
  }
}

export const Container = new ContainerClass();

export function make<T>(type: Constructable<T>): T {
  return new type();
}
