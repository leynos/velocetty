/**
 * @file Bind the mounted terminals and evidence directory to the indexed palette replay.
 * The browser read path returns pixels and PNG bytes to the filmstrip-based restoration poll.
 */
import {liveContexts} from './contexts';
import {activeTerminalHandle} from '../testUtils/terminal-observer';
import {detectRenderer} from './filmstrip-queries';
import {digest} from './digest';
import {evidencePorts, paletteReport, type PaletteWriter} from './palette-evidence';
import {switchAndRecordSibling, type PaletteTimer} from './palette-switch';
import type {Probe} from './launch';
import {hide} from './surfaces';

import {image, recordPaletteRestore, sampleGrid, type RawCapture, type JournalledCapture} from './palette-policy';
import {replayPalette, paintAndRecordCheckpoint, type PalettePorts} from './palette-replay';
type TerminalHandle = Awaited<ReturnType<typeof activeTerminalHandle>>;
type Session = Pick<Probe, 'page' | 'app'> &
  Pick<PaletteTimer, 'now'> & {term: TerminalHandle; saveRaw: (raw: RawCapture) => Promise<void>};

async function paint(handle: TerminalHandle, data: string) {
  return handle.evaluate(async (mounted, text) => {
    // SAFETY: activeTerminalHandle resolves the mounted xterm, including its write and cell APIs.
    const term = mounted as typeof globalThis.__baudProbe.term & typeof mounted;
    await new Promise<void>((resolve) => term.write(text, resolve));
  }, data);
}

async function readCells(handle: TerminalHandle) {
  return handle.evaluate(async (mounted) => {
    // SAFETY: The mounted handle exposes xterm's public cell API.
    const term = mounted as typeof globalThis.__baudProbe.term & typeof mounted;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const line = term.buffer.active.getLine(term.buffer.active.baseY);
    const cells = Array.from({length: 5}, (_, index) => {
      const cell = line?.getCell(index);
      if (!cell) throw new Error('Missing palette cell');
      return [
        cell.getChars(),
        cell.getBgColor(),
        cell.getFgColor(),
        Boolean(cell.isBold()),
        Boolean(cell.isInverse()),
        cell.isBgPalette(),
        cell.isFgPalette(),
        cell.isBgRGB()
      ];
    });
    return cells;
  });
}

type PaletteReader = {
  cells: () => ReturnType<typeof readCells>;
  screenshot: () => Promise<Buffer>;
  decode: (picture: Buffer) => Promise<{width: number; height: number; bitmap: string}>;
  now: () => number;
};

async function readPalette(reader: PaletteReader, id: string) {
  const cells = await reader.cells();
  const picture = await reader.screenshot();
  const captureCompletedAtMs = reader.now();
  return {picture, reading: {id, cells, hash: digest(picture), captureCompletedAtMs}};
}

/** Example: captureAndJournalPalette(reader, 'bel', save) journals the cells and PNG before decoding. */
export async function captureAndJournalPalette(
  reader: PaletteReader,
  id: string,
  save: (raw: RawCapture) => Promise<void>
): Promise<JournalledCapture> {
  const raw = await readPalette(reader, id);
  await save(raw);
  const {width, height, bitmap} = await reader.decode(raw.picture);
  const pixels = sampleGrid(Buffer.from(bitmap, 'base64'), width, height);
  return {journalled: raw, reading: {...raw.reading, pixels}};
}

function terminalPorts({term, page, app, now, saveRaw}: Session) {
  const reader: PaletteReader = {
    cells: () => readCells(term),
    screenshot: () => page.locator('.term_active .xterm-screen').first().screenshot(),
    now,
    decode: (picture) =>
      app.evaluate(({nativeImage}, encoded) => {
        const decoded = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64'));
        return {...decoded.getSize(), bitmap: decoded.toBitmap().toString('base64')};
      }, picture.toString('base64'))
  };
  return {
    paint: (data: string) => paint(term, data),
    captureAndJournal: (id: string) => captureAndJournalPalette(reader, id, saveRaw)
  };
}

async function otherPane(session: Session, persist: PalettePorts['persist']) {
  const term = await activeTerminalHandle(session.page);
  try {
    if (await term.evaluate((active, original) => active === original, session.term))
      throw new Error('Expected another pane');
    const {frame} = await paintAndRecordCheckpoint({...terminalPorts({...session, term}), persist}, 'other', image);
    return frame;
  } finally {
    await term.dispose();
  }
}

/** Example: runPalette(probe, effects) records both terminators on the measured renderer. */
export async function runPalette(probe: Probe, {writer, timer}: {writer: PaletteWriter; timer: PaletteTimer}) {
  const evidence = evidencePorts(probe.destination, writer);
  const term = await activeTerminalHandle(probe.page);
  try {
    const {page, app, actual, rounds, build, destination} = probe;
    const session = {page, app, term, now: timer.now, saveRaw: evidence.saveRaw};
    const passes = rounds === 1 ? 1 : rounds * 2;
    const sha256 = await evidence.writeInputs(passes);
    const contexts = await liveContexts(page);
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
              hide: (mode) => hide(page, app, mode),
              renderer: () => detectRenderer(page),
              recordOther: () => otherPane(session, evidence.persist)
            },
            actual
          ),
        report: paletteReport(destination, {build, actual, sha256, contexts}, writer.write)
      },
      passes
    );
  } finally {
    await term.dispose();
  }
}
