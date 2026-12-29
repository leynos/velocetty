/**
 * @file Bind the mounted terminals and evidence directory to the indexed palette replay.
 * The browser read path returns pixels and PNG bytes to the filmstrip-based restoration poll.
 */
import {copyFile, writeFile} from 'node:fs/promises';
import path from 'node:path';

import {liveContexts} from './contexts';
import {activeTerminalHandle} from '../testUtils/terminal-observer';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {detectRenderer} from './filmstrip-queries';
import {digest} from './digest';
import type {TextFileWriter} from './filmstrip-persistence';
import type {Probe} from './launch';
import {hide} from './surfaces';

import {image, observePaletteRestore, paletteInput, standaloneReplay, sampleGrid} from './palette-policy';
import {replayPalette, checkpoint, type PalettePorts} from './palette-replay';
type TerminalHandle = Awaited<ReturnType<typeof activeTerminalHandle>>;
type Session = Pick<Probe, 'page' | 'app' | 'destination'> & {term: TerminalHandle; now: () => number};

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

type RawCapture = Awaited<ReturnType<typeof readPalette>>;

/** Example: capturePalette(reader, 'bel', save) journals the cells and PNG before decoding. */
export async function capturePalette(reader: PaletteReader, id: string, save: (raw: RawCapture) => Promise<void>) {
  const raw = await readPalette(reader, id);
  await save(raw);
  const {width, height, bitmap} = await reader.decode(raw.picture);
  const pixels = sampleGrid(Buffer.from(bitmap, 'base64'), width, height);
  return {picture: raw.picture, reading: {...raw.reading, pixels}};
}

async function saveRaw(destination: string, {picture, reading}: RawCapture) {
  await writeFile(path.join(destination, `${reading.id}.png`), picture);
  await writeFile(path.join(destination, `${reading.id}.json`), JSON.stringify({...reading, pendingDecode: true}));
}

function terminalPorts({term, page, app, now, destination}: Session) {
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
    capture: (id: string) => capturePalette(reader, id, (raw) => saveRaw(destination, raw))
  };
}

function evidencePorts(destination: string) {
  const persist: PalettePorts['persist'] = async (sample) => {
    await writeFile(path.join(destination, `${sample.id}.json`), JSON.stringify(sample));
  };
  return {
    persist,
    saveRestored: (id: string) => copyFile(path.join(destination, `${id}.png`), path.join(destination, 'restored.png'))
  };
}

async function otherPane(session: Session, persist: PalettePorts['persist']) {
  const term = await activeTerminalHandle(session.page);
  try {
    if (await term.evaluate((active, original) => active === original, session.term))
      throw new Error('Expected another pane');
    return await checkpoint({...terminalPorts({...session, term}), persist}, 'other', image);
  } finally {
    await term.dispose();
  }
}

/** Example: runPalette(probe, clock) records both terminators on the measured renderer. */
export async function runPalette(probe: Probe, now: () => number) {
  const term = await activeTerminalHandle(probe.page);
  try {
    await replay(probe, {page: probe.page, app: probe.app, destination: probe.destination, term, now});
  } finally {
    await term.dispose();
  }
}

async function sibling(session: Session, actual: Probe['actual'], persist: PalettePorts['persist']) {
  const {page, app} = session;
  const restore = await hide(page, app, actual === 'webgl' ? 'over-pool' : 'hidden');
  if (actual === 'webgl') {
    await waitForCondition(
      async () => (await detectRenderer(page)) === 'webgl',
      15_000,
      'New split did not take WebGL'
    );
  }
  const other = await otherPane(session, persist);
  return {
    other,
    restore: async () => {
      await restore();
      await waitForCondition(async () => (await detectRenderer(page)) === actual, 20_000, 'Renderer did not return');
    }
  };
}

/** Example: a failed second poll still produces palette.json with its interrupted restoration. */
export function paletteReport(
  destination: string,
  metadata: Pick<Probe, 'actual' | 'build'> & {sha256: string; contexts: number},
  write: TextFileWriter = writeFile
): PalettePorts['report'] {
  return (samples) => write(path.join(destination, 'palette.json'), JSON.stringify({...metadata, ...samples}));
}

async function replay({actual, rounds, build, destination}: Probe, session: Session) {
  const passes = rounds === 1 ? 1 : rounds * 2;
  const input = paletteInput(passes);
  await writeFile(path.join(destination, 'palette.ansi'), input);
  await writeFile(path.join(destination, 'standalone.ansi'), standaloneReplay(passes));
  const contexts = await liveContexts(session.page);
  const sha256 = digest(Buffer.from(input));
  const evidence = evidencePorts(destination);
  await replayPalette(
    {
      ...terminalPorts(session),
      ...evidence,
      observe: observePaletteRestore,
      now: session.now,
      sibling: () => sibling(session, actual, evidence.persist),
      report: paletteReport(destination, {build, actual, sha256, contexts})
    },
    passes
  );
}
