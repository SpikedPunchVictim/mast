import { z } from 'zod';
import type { EventSignature, ObjectProperty, ParamSignature } from '../ast/types.js';

const objectPropertySchema = z.object({
  name: z.string(),
  callback: z.array(z.string().nullable()).optional(),
});
const paramSignatureSchema = z.object({
  name: z.string().nullable(),
  type: z.string().nullable(),
  callback: z.array(z.string().nullable()).optional(),
  properties: z.array(objectPropertySchema).optional(),
});
const eventSignatureSchema = z.object({ member: z.string(), type: z.string() });
const fieldsSchema = z.object({
  params: z.array(paramSignatureSchema).optional(),
  events: z.array(eventSignatureSchema).optional(),
  properties: z.array(objectPropertySchema).optional(),
});

/**
 * The parameters a symbol row's `fields` says its declaration writes (R-25).
 * A row with none, and one this version cannot read, has no parameters.
 */
export function paramsOf(stored: string | null): readonly ParamSignature[] {
  if (stored === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  const parsed = fieldsSchema.safeParse(value);
  return parsed.success ? parsed.data.params ?? [] : [];
}

/**
 * The `Event<X>` members the symbol row's `fields` says its type declares
 * (R-22). A row with none, and one this version cannot read, has none.
 */
export function eventsOf(stored: string | null): readonly EventSignature[] {
  if (stored === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  const parsed = fieldsSchema.safeParse(value);
  return parsed.success ? parsed.data.events ?? [] : [];
}

/**
 * The function-valued properties a type's symbol row says it declares (O).
 * A row with none, and one this version cannot read, has none.
 */
export function propertiesOf(stored: string | null): readonly ObjectProperty[] {
  if (stored === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  const parsed = fieldsSchema.safeParse(value);
  return parsed.success ? parsed.data.properties ?? [] : [];
}
