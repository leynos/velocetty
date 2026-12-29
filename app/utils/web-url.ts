/** @file Restrict terminal hyperlinks to canonical HTTP(S) browser destinations.
 * Use externalWebUrl from app/ui/external-link-target.ts and return the
 * canonical href for the browser handoff in terminal-links.ts.
 */
import {externalWebUrl} from '../ui/external-link-target';

/** Example: webUrl('https://example.org') returns 'https://example.org/'. */
export function webUrl(value: unknown): string | undefined {
  const destination = externalWebUrl(value);
  return destination ? new URL(destination).href : undefined;
}
