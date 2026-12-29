/**
 * @file Main-process validation for URLs received from the renderer.
 *
 * App packaging cannot import shared TypeScript at runtime, so this boundary
 * mirrors shared/src/types/links.ts, the canonical destination policy.
 * test/unit/link-policy.property.test.ts checks both validators together.
 */
import type {LinkTarget} from '@shared/types/links';
import {z} from 'zod';

const linkTargetSchema = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('plain'), url: z.string()}),
  z.object({kind: z.literal('anchor'), url: z.string(), text: z.string()})
]);

const isForbiddenUrlCharacter = (character: string): boolean => {
  const code = character.codePointAt(0) ?? 0;
  if (code <= 32) return true;
  return code >= 127 && code <= 159;
};

/**
 * Accepts an absolute HTTP(S) URL without normalizing its original spelling.
 *
 * @example externalWebUrl('https://example.org/a%2Fb?q=One#L42') returns that
 * exact destination string.
 */
export const externalWebUrl = (candidate: unknown): string | null => {
  const string = z.string().safeParse(candidate);
  if (!string.success) return null;
  if (!/^https?:\/\//i.test(string.data)) return null;
  if ([...string.data].some((character) => isForbiddenUrlCharacter(character))) return null;
  try {
    const url = new URL(string.data);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.hostname ? string.data : null;
  } catch {
    return null;
  }
};

/** Captures only a validated menu target from an untrusted renderer payload. */
export const externalLinkTarget = (candidate: unknown): LinkTarget | null => {
  const parsed = linkTargetSchema.safeParse(candidate);
  if (!parsed.success) return null;
  const value = parsed.data;
  const url = externalWebUrl(value.url);
  if (!url) return null;
  if (value.kind === 'plain') return {kind: 'plain', url};
  const text = value.text;
  if (/\p{Cc}/u.test(text)) {
    return null;
  }
  return {kind: 'anchor', url, text};
};
