import type { Event, Tool } from './types';

// A member declared `Event<X>` in another file: the listener's parameter is
// that file's `X`, so nothing in the calling file says it (R-22, cross-file).
export class RemoteEmitter {
  onEvent!: Event<Tool>;
}

export interface RemoteWidget {
  onAction: Event<Tool>;
}
