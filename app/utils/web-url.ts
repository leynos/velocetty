/** @file Restrict terminal hyperlinks to canonical HTTP(S) browser destinations. */
import {isString} from './runtime-guards';

/** Example: webUrl('https://example.org') returns 'https://example.org/'. */
export function webUrl(value: unknown): string | undefined {
  if (!isString(value) || /\p{Cc}/u.test(value)) return;
  try {
    const destination = new URL(value);
    if (destination.protocol === 'https:' || destination.protocol === 'http:') return destination.href;
  } catch {
    // Invalid terminal text is ordinary output, not a browser destination.
    return;
  }
}
