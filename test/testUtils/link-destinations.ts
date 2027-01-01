/**
 * @file Pair terminal prose with the URL selected by xterm's automatic
 * plain-text link provider, rather than an explicit OSC 8 anchor. The
 * `test/unit/link-hit.test.ts` suite uses these pairs to check punctuation and
 * wrapped-range trimming while keeping the visible label distinct.
 */
export const destinations = [
  ["''https://example.org/''", 'https://example.org/'],
  ["['https://example.org/a'b'].", "https://example.org/a'b"],
  ["https://example.org/ends'", "https://example.org/ends'"],
  ['https://example.org/?q=hello!', 'https://example.org/?q=hello!'],
  ['https://example.org/path;', 'https://example.org/path;'],
  ['(https://example.org/path;).', 'https://example.org/path;'],
  ['See (https://example.org/docs).', 'https://example.org/docs'],
  ["curl 'https://example.org/a(b)'", 'https://example.org/a(b)'],
  ["curl 'https://example.org/a'b?q=c'd'", "https://example.org/a'b?q=c'd"],
  ['(https://example.org/a(b)).', 'https://example.org/a(b)'],
  ['https://example.org/?q=hello)', 'https://example.org/?q=hello)'],
  ['https://example.org/a(b)).', 'https://example.org/a(b)).']
] as const;
