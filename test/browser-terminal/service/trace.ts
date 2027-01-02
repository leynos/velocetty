/**
 * @file Shared PTY trace for the Node client and browser probe.
 * Octal escapes split a scalar and an ANSI sequence across separate writes.
 */
export const trace = {
  command: "printf '\\303'; sleep 0.1; printf '\\251\\033['; sleep 0.1; printf '31mDONE\\033[0m\\n'",
  sentinel: 'éDONE',
  raw: 'é\x1B[31mDONE'
};
