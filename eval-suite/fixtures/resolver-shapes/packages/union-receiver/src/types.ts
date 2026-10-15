// A receiver declared with a union (checker-widening s23): one edge when every member
// leads to the same declaration of the method, an edge to each when they lead to several
// and the receiver is not tested before the call, none otherwise.
export interface Base { getNode(): string }
export interface Exec extends Base { run(): void; own(): void }
export interface Load extends Base { load(): void; own(): void }
export class Alone { getNode(): string { return ''; } }
export type Ctx = Exec | Load;
export type Maybe = Exec | Load | undefined;
export type WithAlone = Exec | Alone;
export type WithObject = Exec | { getNode(): string };
