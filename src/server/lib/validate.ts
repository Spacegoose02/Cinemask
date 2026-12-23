import { z } from 'zod';
import { HttpError } from './errors.js';

/** Parses untrusted input, turning validation failures into a 400 with field messages. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const detail = result.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
    throw new HttpError(400, detail || 'Invalid request', 'validation');
  }
  return result.data;
}

/**
 * A yes/no query parameter. `z.coerce.boolean()` turns every non-empty string into true, so
 * `?deleteFiles=false` would mean yes; this reads true/false, 1/0, yes/no and on/off as written.
 */
export const queryBool = (fallback: boolean) => z.stringbool().default(fallback);
