/** @file Convert dropped file and web URLs into literal session input. */
import {fileURLToPath, URL} from 'node:url';

const hasControl = (text: string) => /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text);

/** Example: droppedInput('https://example.org/') requests shell quoting. */
export const droppedInput = (url: string) => {
  if (hasControl(url)) return;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') {
      // Bun on Windows can replace invalid UTF-8 with U+FFFD. Validate the
      // escapes strictly, then let the platform convert the original URL once.
      if (hasControl(decodeURIComponent(parsed.pathname))) return;
      const data = fileURLToPath(parsed);
      if (data && !hasControl(data)) return {uid: null, data, escaped: true};
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return {uid: null, data: parsed.href, escaped: true};
    }
  } catch {
    // Malformed URLs and invalid file encodings have no terminal representation.
    return;
  }
};
