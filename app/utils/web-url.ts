/** @file Validate terminal hyperlinks without changing their destination text.
 * The browser handoff must preserve the complete URL captured by the renderer.
 */
import {validWebUrl} from './links-policy';

/** Example: webUrl('https://example.org/a/../b%2Fc?q=One#L42') preserves that string. */
export function webUrl(value: unknown): string | undefined {
  return validWebUrl(value) ?? undefined;
}
