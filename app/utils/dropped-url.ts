/**
 * @file Convert dropped file and web URLs into validated text for window-drops.ts.
 * Controls and invalid file encodings yield a bounded refusal without sensitive input.
 * On success the navigation and open handlers in window-drops.ts send the serialized
 * link or native path with escaped: true so session-input.ts calls insertDroppedPath.
 */
import {fileURLToPath, URL} from 'node:url';

export type Refusal = 'control-character' | 'invalid-encoding' | 'unsupported-scheme' | 'malformed-url';
type DroppedInput = {ok: true; data: string} | {ok: false; reason: Refusal};
type ConvertPath = (url: URL, options: {windows: boolean}) => string;

const hasControl = (text: string) => /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text);

// Bun on Windows can replace invalid UTF-8 with U+FFFD. Strictly check escapes
// before converting the original URL exactly once on the receiving OS.
function pathRefusal(pathname: string): Refusal | null {
  try {
    return hasControl(decodeURIComponent(pathname)) ? 'control-character' : null;
  } catch (error) {
    if (error instanceof URIError) return 'invalid-encoding';
    throw error;
  }
}

function fileInput(parsed: URL, platform: NodeJS.Platform, convert: ConvertPath): DroppedInput {
  const reason = pathRefusal(parsed.pathname);
  if (reason) return {ok: false, reason};
  let data: string;
  try {
    data = convert(parsed, {windows: platform === 'win32'});
  } catch (error) {
    if (error instanceof TypeError) return {ok: false, reason: 'malformed-url'};
    throw error;
  }
  if (!data) return {ok: false, reason: 'malformed-url'};
  if (hasControl(data)) return {ok: false, reason: 'control-character'};
  return {ok: true, data};
}

/** Example: droppedInput('https://example.org/a b', 'linux') returns the serialized link ending in a%20b. */
export function droppedInput(
  url: string,
  platform: NodeJS.Platform,
  convert: ConvertPath = fileURLToPath
): DroppedInput {
  // URL parsing strips some controls, including embedded tabs and line breaks.
  if (hasControl(url)) return {ok: false, reason: 'control-character'};
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (error) {
    if (error instanceof TypeError) return {ok: false, reason: 'malformed-url'};
    throw error;
  }
  if (parsed.protocol === 'file:') return fileInput(parsed, platform, convert);
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return {ok: true, data: parsed.href};
  return {ok: false, reason: 'unsupported-scheme'};
}
