/**
 * @file Define delayed-wrap terminal inputs and exact buffer checkpoints.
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
  wraparoundMode: boolean;
  base: number;
  marker: number;
  guards: readonly string[];
  viewport: readonly string[];
  scrollback: readonly string[];
}>;
export type BorderTraceStep = Readonly<{name: string; input: string; expected: BorderCheckpoint}>;

function rowWithText(width: number, column: number, text: string): string {
  return `${' '.repeat(column)}${text}${' '.repeat(width - column - text.length)}`;
}

function initialViewport({cols, rows, region}: BorderTrial): string[] {
  const viewport = Array.from({length: rows}, () => ' '.repeat(cols));
  const bottom = region ? rows - 1 : rows;
  if (region) {
    viewport[0] = rowWithText(cols, 0, 'TOP');
    viewport[rows - 1] = rowWithText(cols, 0, 'END');
  }
  viewport[bottom - 2] = rowWithText(cols, 0, 'M');
  viewport[bottom - 1] = rowWithText(cols, cols - 1, 'X');
  return viewport;
}

function replaceCell(row: string, column: number, character: string): string {
  return `${row.slice(0, column)}${character}${row.slice(column + 1)}`;
}

function scrollRegion(viewport: readonly string[], rows: number, region: boolean): string[] {
  if (!region) return [...viewport.slice(1), ' '.repeat(viewport[0]?.length ?? 0)];
  const scrolled = [...viewport];
  for (let index = 1; index < rows - 2; index += 1) scrolled[index] = viewport[index + 1] ?? '';
  scrolled[rows - 2] = ' '.repeat(viewport[0]?.length ?? 0);
  return scrolled;
}

type CheckpointStage = 'margin' | 'action' | 'followup';

function shouldScroll({wrap, action, region}: BorderTrial, stage: CheckpointStage): boolean {
  return wrap && stage !== 'margin' && (action === 'print' || (action === 'erase' && stage === 'followup')) && !region;
}

function shouldWrapLine({wrap, action}: BorderTrial, stage: CheckpointStage): boolean {
  return wrap && stage !== 'margin' && (action === 'print' || (action === 'erase' && stage === 'followup'));
}

function checkpoint(trial: BorderTrial, viewport: readonly string[], stage: CheckpointStage): BorderCheckpoint {
  const {cols, rows, region, wrap} = trial;
  const bottom = region ? rows - 1 : rows;
  const scrolls = shouldWrapLine(trial, stage);
  const scrollback = shouldScroll(trial, stage) ? [' '.repeat(cols)] : [];
  const marker = viewport.findIndex((line) => line.includes('M'));
  const last = viewport.at(-1) ?? '';
  const guards = region ? [(viewport[0] ?? '').trimEnd(), last.trimEnd()] : [];
  const x = cursorX(trial, stage, scrolls);
  return {
    x,
    y: bottom - 1,
    wrapped: scrolls,
    wraparoundMode: wrap,
    base: scrollback.length,
    marker,
    guards,
    viewport,
    scrollback
  };
}

function cursorX({cols, action}: BorderTrial, stage: CheckpointStage, scrolls: boolean): number {
  if (stage === 'margin') return cols;
  if (scrolls) return 1;
  const columns =
    stage === 'followup'
      ? {return: 1, left: cols - 1, erase: cols, print: cols}
      : {return: 0, left: cols - 2, erase: cols, print: cols};
  return columns[action];
}

function actionViewport(trial: BorderTrial, stage: CheckpointStage): string[] {
  const {cols, rows, action, region} = trial;
  let viewport = initialViewport(trial);
  const scrolls = shouldWrapLine(trial, stage);
  if (scrolls) {
    viewport = scrollRegion(viewport, rows, region);
    const bottom = region ? rows - 2 : rows - 1;
    viewport[bottom] = rowWithText(cols, 0, 'x');
    return viewport;
  }
  if (stage !== 'followup' && action !== 'print') return viewport;
  const columns = {return: 0, left: cols - 2, erase: cols - 1, print: cols - 1};
  const column = columns[action];
  const cursorRow = region ? rows - 2 : rows - 1;
  viewport[cursorRow] = replaceCell(viewport[cursorRow] ?? '', column, 'x');
  return viewport;
}

function marginCheckpoint(trial: BorderTrial): BorderTraceStep {
  const {cols, rows, region, wrap} = trial;
  const bottom = region ? rows - 1 : rows;
  const guards = region ? `\x1B[1;1HTOP\x1B[${rows};1HEND\x1B[2;${bottom}r` : '';
  const input = `${guards}\x1B[?7${wrap ? 'h' : 'l'}\x1B[${bottom - 1};1HM\x1B[${bottom};${cols}HX`;
  return {name: 'margin', input, expected: checkpoint(trial, initialViewport(trial), 'margin')};
}

function actionCheckpoint(trial: BorderTrial): BorderTraceStep {
  const stage: CheckpointStage = trial.action === 'print' ? 'followup' : 'action';
  return {
    name: trial.action,
    input: actions[trial.action],
    expected: checkpoint(trial, actionViewport(trial, stage), stage)
  };
}

function followupCheckpoint(trial: BorderTrial): BorderTraceStep {
  return {
    name: 'followup',
    input: 'x',
    expected: checkpoint(trial, actionViewport(trial, 'followup'), 'followup')
  };
}

/** Example: a delayed-wrap trace includes a printable after CR, cursor-left and erase. */
export function borderTrace(trial: BorderTrial): readonly BorderTraceStep[] {
  const margin = marginCheckpoint(trial);
  const action = actionCheckpoint(trial);
  return trial.action === 'print' ? [margin, action] : [margin, action, followupCheckpoint(trial)];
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
