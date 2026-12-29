/**
 * @file Assign palette evidence paths and persist raw captures before decoding.
 * The CLI supplies all writes and copies so the replay can run against a recording writer.
 */
import path from 'node:path';
import type {Probe} from './launch';
import type {TextFileWriter} from './filmstrip-persistence';
import type {PalettePorts} from './palette-replay';
import {paletteInput, standaloneReplay} from './palette-input';
import type {Frame, RawCapture, JournalledCapture} from './palette-policy';
import {
  classifyRestore,
  pollPaletteRestore,
  restoreReport,
  type RecordedRestoration,
  type RestoreSample
} from './palette-restore';
import {digest} from './digest';

export type PaletteWriter = Readonly<{
  write: (file: string, content: string | Buffer) => Promise<void>;
  copy: (source: string, destination: string) => Promise<void>;
}>;

/** Example: a failed second poll still produces palette.json with its interrupted restoration. */
export function paletteReport(
  destination: string,
  metadata: Pick<Probe, 'actual' | 'build'> & {sha256: string; contexts: number},
  write: TextFileWriter
): PalettePorts['report'] {
  return (samples) => write(path.join(destination, 'palette.json'), JSON.stringify({...metadata, ...samples}));
}

/** Example: the pending-decode JSON survives a failed native image conversion. */
export function evidencePorts(destination: string, {write, copy}: PaletteWriter) {
  async function writeInputs(passes: number) {
    const input = paletteInput(passes);
    await write(path.join(destination, 'palette.ansi'), input);
    await write(path.join(destination, 'standalone.ansi'), standaloneReplay(passes));
    return digest(Buffer.from(input));
  }
  async function saveRaw({picture, reading}: RawCapture) {
    await write(path.join(destination, `${reading.id}.png`), picture);
    await write(path.join(destination, `${reading.id}.json`), JSON.stringify({...reading, pendingDecode: true}));
  }

  const persist: PalettePorts['persist'] = async (sample) => {
    await write(path.join(destination, `${sample.id}.json`), JSON.stringify(sample));
  };
  return {
    writeInputs,
    saveRaw,
    persist,
    saveRestored: (id: string) => copy(path.join(destination, `${id}.png`), path.join(destination, 'restored.png'))
  };
}

/** A failed capture or write still leaves the replay with all classified readings. */
export class InterruptedRestore extends Error {
  constructor(
    readonly samples: RestoreSample[],
    cause: unknown
  ) {
    super(`Palette restoration interrupted: ${String(cause)}`, {cause});
    this.name = 'InterruptedRestore';
  }
}

/** Example: a failed second poll carries the first classified sample to the report writer. */
export async function recordPaletteRestore(
  captureAndJournal: (id: string) => Promise<JournalledCapture>,
  expected: Frame,
  {startedAtMs, persist}: {startedAtMs: number; persist: (sample: RestoreSample, picture: Buffer) => Promise<void>}
): Promise<RecordedRestoration> {
  const samples: RestoreSample[] = [];
  const capture = async () => {
    const id = samples.length === 0 ? 'restored-first' : `restored-${samples.length + 1}`;
    const {reading, journalled} = await captureAndJournal(id);
    const sample = classifyRestore(expected, reading, startedAtMs);
    // Retain the failed sidecar's contents as well as earlier successful readings.
    samples.push(sample);
    await persist(sample, journalled.picture);
    return sample;
  };
  try {
    const outcome = await pollPaletteRestore(capture);
    return restoreReport(outcome, samples);
  } catch (error) {
    throw new InterruptedRestore(samples, error);
  }
}
