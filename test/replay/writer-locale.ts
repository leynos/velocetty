/**
 * @file Keep schema validation in the driver so the disposable writer needs no packages.
 * pty.ts reads this metadata after writer.ts publishes the timing record.
 */
import {z} from 'zod';

const name = z.string().min(1);
const locale = z.strictObject({LANG: name, LC_ALL: name, LC_CTYPE: name});

/** Example: reject incomplete locale metadata before publishing shell measurements. */
export function parseLocale(text: string) {
  const result = locale.safeParse(JSON.parse(text));
  if (!result.success) throw new Error('Writer locale mismatch');
  return result.data;
}
