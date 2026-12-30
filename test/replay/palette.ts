/**
 * @file Bind the mounted terminals and evidence directory to the indexed palette replay.
 * palette-evidence binds journalling to the deadline poll from palette-restore and filmstrip-capture.
 * readPalette and decodePalette can also be used directly for a read-only comparison.
 */
import {digest} from './digest';
import {evidencePorts, paletteReport, recordPaletteRestore, type PaletteWriter} from './palette-evidence';
import {switchAndRecordSibling, type PaletteTimer} from './palette-switch';
import type {Probe} from './launch';
import {image} from './palette-input';
import {sampleGrid} from './palette-grid';
import type {Reading, PaletteCells, RawCapture, JournalledCapture} from './palette-policy';
import {replayPalette, paintAndRecordCheckpoint, type PalettePorts} from './palette-replay';

export type PaletteBrowser<T> = Pick<PaletteReader, 'screenshot' | 'decode'> & {
  activeTerminalHandle: () => Promise<T>;
  sameTerminal: (active: T, original: T) => Promise<boolean>;
  dispose: (term: T) => Promise<void>;
  liveContexts: () => Promise<number>;
  hide: (mode: 'hidden' | 'over-pool') => Promise<() => Promise<void>>;
  detectRenderer: () => Promise<Probe['actual']>;
  paint: (term: T, data: string) => Promise<void>;
  readCells: (term: T) => Promise<PaletteCells>;
};
type Session<T> = {browser: PaletteBrowser<T>; term: T; now: () => number; saveRaw: (raw: RawCapture) => Promise<void>};

type PaletteReader = {
  cells: () => Promise<PaletteCells>;
  screenshot: () => Promise<Buffer>;
  decode: (picture: Buffer) => Promise<{width: number; height: number; bitmap: string}>;
  now: () => number;
};

/** Example: readPalette(reader, 'st') returns the raw screenshot and indexed cells without saving them. */
export async function readPalette(reader: PaletteReader, id: string): Promise<RawCapture> {
  const {cells, cellWidth} = await reader.cells();
  const picture = await reader.screenshot();
  const captureCompletedAtMs = reader.now();
  return {picture, reading: {id, cells, cellWidth, hash: digest(picture), captureCompletedAtMs}};
}

/** Example: captureAndJournalPalette(reader, 'bel', save) journals the cells and PNG before decoding. */
export async function captureAndJournalPalette(
  reader: PaletteReader,
  id: string,
  save: (raw: RawCapture) => Promise<void>
): Promise<JournalledCapture> {
  const raw = await readPalette(reader, id);
  await save(raw);
  return {journalled: raw, reading: await decodePalette(reader, raw)};
}

/** Example: decodePalette(reader, raw) samples the grid without creating a sidecar. */
export async function decodePalette(reader: Pick<PaletteReader, 'decode'>, raw: RawCapture): Promise<Reading> {
  const {width, height, bitmap} = await reader.decode(raw.picture);
  const grid = sampleGrid(Buffer.from(bitmap, 'base64'), {width, height, cellWidth: raw.reading.cellWidth});
  const reading = grid.ok ? {...raw.reading, pixels: grid.pixels} : {...raw.reading, pixels: null, reason: grid.reason};
  return reading;
}

function terminalPorts<T>({term, browser, now, saveRaw}: Session<T>) {
  const reader: PaletteReader = {
    cells: () => browser.readCells(term),
    screenshot: browser.screenshot,
    decode: browser.decode,
    now
  };
  return {
    paint: (data: string) => browser.paint(term, data),
    captureAndJournal: (id: string) => captureAndJournalPalette(reader, id, saveRaw)
  };
}

async function otherPane<T>(session: Session<T>, persist: PalettePorts['persist']) {
  const term = await session.browser.activeTerminalHandle();
  try {
    if (await session.browser.sameTerminal(term, session.term)) throw new Error('Expected another pane');
    const {frame} = await paintAndRecordCheckpoint({...terminalPorts({...session, term}), persist}, 'other', image);
    return frame;
  } finally {
    await session.browser.dispose(term);
  }
}

/** Example: runPalette(probe, effects) records both terminators on the measured renderer. */
export async function runPalette<T>(
  probe: Pick<Probe, 'actual' | 'rounds' | 'build' | 'destination'>,
  {writer, timer, browser}: {writer: PaletteWriter; timer: PaletteTimer; browser: PaletteBrowser<T>}
) {
  const evidence = evidencePorts(probe.destination, writer);
  const term = await browser.activeTerminalHandle();
  try {
    const {actual, rounds, build, destination} = probe;
    const session = {browser, term, now: timer.now, saveRaw: evidence.saveRaw};
    const passes = rounds === 1 ? 1 : rounds * 2;
    const sha256 = await evidence.writeInputs(passes);
    const contexts = await browser.liveContexts();
    await replayPalette(
      {
        ...terminalPorts(session),
        persist: evidence.persist,
        saveRestored: evidence.saveRestored,
        recordRestore: recordPaletteRestore,
        now: timer.now,
        sibling: () =>
          switchAndRecordSibling(
            {
              ...timer,
              hide: browser.hide,
              renderer: browser.detectRenderer,
              recordOther: () => otherPane(session, evidence.persist)
            },
            actual
          ),
        report: paletteReport(destination, {build, actual, sha256, contexts}, writer.write)
      },
      passes
    );
  } finally {
    await browser.dispose(term);
  }
}
