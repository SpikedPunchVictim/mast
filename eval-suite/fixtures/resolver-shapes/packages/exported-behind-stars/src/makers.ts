import { Tool } from './types';

export function make(a?: unknown): Tool { void a; return new Tool(); }
