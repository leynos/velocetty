/** @file Pair terminal prose with the exact URL selected by the plain-text provider. */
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
