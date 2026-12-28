/**
 * @file Convert serializable xterm buffer snapshots into border observations.
 * The page-side probe captures raw buffer fields; this pure reader shapes them
 * for the comparison oracle and unit tests.
 */
export type BorderRawObservation = Readonly<{
  cursorX: number;
  cursorY: number;
  base: number;
  wrapped: boolean | undefined;
  lines: readonly (string | undefined)[];
  region: boolean;
}>;

export type BorderObservation = Readonly<{
  x: number;
  y: number;
  wrapped: boolean | undefined;
  base: number;
  marker: number;
  guards: readonly (string | undefined)[];
}>;

/** Example: readBorderObservation maps xterm's active buffer into one checkpoint. */
export function readBorderObservation(raw: BorderRawObservation): BorderObservation {
  const {cursorX, cursorY, base, wrapped, lines, region} = raw;
  const guards = region ? [lines[0], lines.at(-1)] : [];
  return {x: cursorX, y: cursorY, wrapped, base, marker: lines.indexOf('M'), guards};
}
