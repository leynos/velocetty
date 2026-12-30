/** @file Validates external web destinations and preserves their original text.
 * Define LinkTarget, TerminalMenuArgs and LinkMenuCommand. Validate with
 * linkTarget and visibleLinkText. The main-process runtime copy is generated
 * byte-for-byte by bin/sync-link-policy-runtime.ts.
 */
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

/** A target captured at activation or when its context menu opens. */
export type LinkTarget = Readonly<{kind: 'plain'; url: string}> | Readonly<{kind: 'anchor'; url: string; text: string}>;

/** The pane callback and its bound dispatcher share the captured arguments. */
export type TerminalMenuArgs = [selection: string, link?: LinkTarget, shiftKey?: boolean];

/** A menu request bound to its captured target, not the current selection. */
export type LinkMenuCommand =
  | Readonly<{id: 'link.open' | 'link.copyUrl'; args: {url: string}}>
  | Readonly<{id: 'link.copyText'; args: {text: string}}>;

/**
 * Accepts only absolute HTTP(S) destinations without surrounding whitespace.
 *
 * @example validWebUrl('https://example.org/a%2Fb?q=One#L42') preserves the
 * original escapes and returns the same string.
 */
export const validWebUrl = (candidate: unknown): string | null => {
  const string = z.string().safeParse(candidate);
  if (!string.success) return null;
  if (!/^https?:\/\//i.test(string.data)) return null;
  if ([...string.data].some((character) => isForbiddenUrlCharacter(character))) return null;
  try {
    const parsed = new URL(string.data);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    return parsed.hostname ? string.data : null;
  } catch {
    return null;
  }
};

/** Removes terminal controls while retaining Unicode link labels. */
export const visibleLinkText = (text: string): string => {
  let visible = '';
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (character === '\u001B' && text.charAt(index + 1) === '[') {
      index += 2;
      while (index < text.length && (text.codePointAt(index) ?? 0) < 64) index += 1;
      continue;
    }
    if (!/\p{Cc}/u.test(character)) visible += character;
  }
  return visible;
};

/**
 * Validates a link payload at an IPC or command boundary.
 *
 * @example linkTarget({kind: 'anchor', url: 'https://example.org/', text: 'Build log ✓'})
 * returns the labelled destination.
 */
export const linkTarget = (candidate: unknown): LinkTarget | null => {
  const parsed = linkTargetSchema.safeParse(candidate);
  if (!parsed.success) return null;
  const value = parsed.data;
  const url = validWebUrl(value.url);
  if (!url) return null;
  if (value.kind === 'plain') return {kind: 'plain', url};
  if (/\p{Cc}/u.test(value.text)) return null;
  return {kind: 'anchor', url, text: value.text};
};
