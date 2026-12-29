/** @file Find HTTP(S) destinations in a logical line without terminal geometry.
 * The terminal adapter maps UTF-16 offsets back to cell boundaries.
 */
import {validWebUrl} from './links';

const delimiters = new Map([
  [')', '('],
  [']', '['],
  ['}', '{']
]);

function closingSurplus(candidate: string) {
  const counts = new Map<string, number>();
  for (const [closing, opening] of delimiters) {
    counts.set(closing, candidate.split(closing).length - candidate.split(opening).length);
  }
  return counts;
}

function surroundingOpeners({input: text, index}: RegExpExecArray) {
  let start = index;
  while (start > 0 && /[({['`]/u.test(text.charAt(start - 1))) start--;
  return text.slice(start, index);
}

function matchingOpener(last: string) {
  if (last === "'" || last === '`') return last;
  return delimiters.get(last);
}

function trimSurroundingPunctuation(match: RegExpExecArray): string {
  const candidate = match[0];
  const preceding = surroundingOpeners(match);
  // Without a matching opener, even a trailing ')' can be literal query data.
  if (!preceding) return candidate;
  const surplus = closingSurplus(candidate);
  let confirmedEnd = candidate.length;
  let opener = 0;
  for (let end = candidate.length - 1; end >= 0; end--) {
    const last = candidate.charAt(end);
    if (/[.,!?;:]/u.test(last)) continue;
    const opening = matchingOpener(last);
    if (!opening) break;
    opener = preceding.indexOf(opening, opener);
    if (opener < 0) break;
    // Symmetric quotes are bounded by the available preceding openers.
    const count = surplus.get(last) ?? preceding.length;
    if (count <= 0) break;
    surplus.set(last, count - 1);
    opener++;
    confirmedEnd = end;
  }
  return candidate.slice(0, confirmedEnd);
}

/** Example: '(https://example.org/)' yields the inner URL at offset one. */
export function* webLinkCandidates(text: string) {
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+/giu)) {
    const candidate = trimSurroundingPunctuation(match);
    const url = validWebUrl(candidate);
    if (!url) continue;
    yield {url, index: match.index};
  }
}
