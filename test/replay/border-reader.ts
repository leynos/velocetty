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
  wraparoundMode: boolean;
  viewport: readonly (string | undefined)[];
  scrollback: readonly (string | undefined)[];
  region: boolean;
}>;

export type BorderObservation = Readonly<{
  x: number;
  y: number;
  wrapped: boolean | undefined;
  wraparoundMode: boolean;
  base: number;
  marker: number;
  guards: readonly (string | undefined)[];
  viewport: readonly (string | undefined)[];
  scrollback: readonly (string | undefined)[];
}>;

/** Example: readBorderObservation maps xterm's active buffer into one checkpoint. */
export function readBorderObservation(raw: BorderRawObservation): BorderObservation {
  const {cursorX, cursorY, base, wrapped, wraparoundMode, viewport, scrollback, region} = raw;
  const guards = region ? [viewport[0]?.trimEnd(), viewport.at(-1)?.trimEnd()] : [];
  return {
    x: cursorX,
    y: cursorY,
    wrapped,
    wraparoundMode,
    base,
    marker: viewport.findIndex((line) => line?.includes('M')),
    guards,
    viewport,
    scrollback
  };
}
