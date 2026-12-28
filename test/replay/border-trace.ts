/**
 * @file Define the delayed-wrap terminal inputs and expected checkpoints.
 * The replay runner consumes these traces, while the border unit suite checks
 * the complete geometry, region, wrap and action matrix independently.
 */
const actions = {print: 'x', return: '\r', left: '\x1B[D', erase: '\x1B[K'} as const;

export type BorderAction = keyof typeof actions;
export type BorderTrial = Readonly<{cols: number; rows: number; region: boolean; wrap: boolean; action: BorderAction}>;
export type BorderCheckpoint = Readonly<{
  x: number;
  y: number;
  wrapped: boolean;
  base: number;
  marker: number;
  guards: readonly string[];
}>;
export type BorderTraceStep = Readonly<{name: string; input: string; expected: BorderCheckpoint}>;

function expectedX({cols, action}: BorderTrial, scroll: boolean) {
  const columns = {left: cols - 2, return: 0, erase: cols, print: cols};
  return scroll ? 1 : columns[action];
}

/** Example: after a margin write, borderTrace returns the margin and action checkpoints. */
export function borderTrace(trial: BorderTrial): readonly [BorderTraceStep, BorderTraceStep] {
  const {cols, rows, region, wrap, action} = trial;
  const bottom = region ? rows - 1 : rows;
  const guards = region ? `\x1B[1;1HTOP\x1B[${rows};1HEND\x1B[2;${bottom}r` : '';
  const prefix = `${guards}\x1B[?7${wrap ? 'h' : 'l'}\x1B[${bottom - 1};1HM\x1B[${bottom};${cols}HX`;
  const scroll = wrap && action === 'print';
  const checkpoint = (scrolled: boolean, x: number): BorderCheckpoint => ({
    x,
    y: bottom - 1,
    wrapped: scrolled,
    base: scrolled && !region ? 1 : 0,
    marker: bottom - 2 - Number(scrolled),
    guards: region ? ['TOP', 'END'] : []
  });
  return [
    {name: 'margin', input: prefix, expected: checkpoint(false, cols)},
    {name: action, input: actions[action], expected: checkpoint(scroll, expectedX(trial, scroll))}
  ];
}

const geometries = [
  {cols: 80, rows: 24},
  {cols: 81, rows: 25}
] as const;

function* variationsForWrap({
  cols,
  rows,
  region,
  wrap
}: Readonly<{
  cols: number;
  rows: number;
  region: boolean;
  wrap: boolean;
}>): Generator<BorderTrial> {
  for (const action of ['print', 'return', 'left', 'erase'] as const) yield {cols, rows, region, wrap, action};
}

function* variationsForRegion({cols, rows, region}: Readonly<{cols: number; rows: number; region: boolean}>) {
  for (const wrap of [true, false]) yield* variationsForWrap({cols, rows, region, wrap});
}

function* variationsForGeometry({cols, rows}: Readonly<{cols: number; rows: number}>) {
  for (const region of [true, false]) yield* variationsForRegion({cols, rows, region});
}

/** Example: variations() yields 32 trials across two sizes, two regions, two wrap states and four actions. */
export function* variations(): Generator<BorderTrial> {
  for (const geometry of geometries) yield* variationsForGeometry(geometry);
}
