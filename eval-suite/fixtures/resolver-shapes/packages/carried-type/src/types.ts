import { createApiRef, createDecorator, createTag } from './services';
import type { ServiceIdentifier } from './services';

export interface ITool { run(): void }
// The constant and the interface under one name, as vscode writes them.
export const ITool = createDecorator<ITool>('tool');

export interface Api { run(): void }
export interface Extended extends Api { more(): void }
export class Impl implements Api { run(): void {} }

export const apiRef = createApiRef<Api>({ id: 'api' });
export const extendedRef = createDecorator<Extended>('extended');
export const implRef = createDecorator<Impl>('impl');
export const tagged = createTag<Api>('api');
// The annotation is what a caller sees, and says a class below the one written.
export const annotated: ServiceIdentifier<Impl> = createDecorator<Impl>('annotated');
