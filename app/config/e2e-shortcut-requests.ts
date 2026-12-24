/** @file Parses complete shortcut requests without consuming an unfinished line. */
/**
 * One request line, split into the caller's token and the chord.
 *
 * The harness writes `<token>` and a tab before the chord. The token travels
 * back in the reply so the caller can tell its reply from an earlier press of
 * the same chord; a line without a tab still presses its chord, which keeps a
 * handwritten request working.
 */
export type ProbeRequest = Readonly<{
  /** The caller's token and a trailing space, or nothing for a bare chord. */
  readonly replyPrefix: string;
  readonly shortcut: string;
}>;

/**
 * Splits one request line into the caller's token and the chord.
 *
 * @param line - A request as the harness wrote it.
 * @returns The reply prefix, empty for a bare chord, and the chord to press.
 *
 * @example
 * ```ts
 * parseRequest('#7\tctrl+alt+shift+n'); // {replyPrefix: '#7 ', shortcut: 'ctrl+alt+shift+n'}
 * ```
 */
export const parseRequest = (line: string): ProbeRequest => {
  const tab = line.indexOf('\t');
  return tab === -1
    ? {replyPrefix: '', shortcut: line}
    : {replyPrefix: `${line.slice(0, tab)} `, shortcut: line.slice(tab + 1)};
};

/** Returns the next file offset and complete requests in append order.
 * Example: readRequests('a\nb', 0) consumes only the first two characters.
 */
export function readRequests(contents: string, offset: number) {
  const end = contents.lastIndexOf('\n') + 1;
  if (end <= offset) return {offset, requests: []};
  const requests = contents
    .slice(offset, end - 1)
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => parseRequest(line));
  return {offset: end, requests};
}
