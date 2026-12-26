import type { Tool } from './types';

// O's second half: the parameter is a named type, an inline literal or an
// intersection, and all of it is declared in another file.
export interface RemoteOptions {
  onReady: (t: Tool) => void;
}

export function configured(options: RemoteOptions): void {
  void options;
}

export function configuredInline(options: { onReady: (t: Tool) => void }): void {
  void options;
}

export function configuredThrough(options: { count: number } & { onReady: (t: Tool) => void }): void {
  void options;
}
