/**
 * @file Assign palette evidence paths and persist raw captures before decoding.
 * The CLI supplies all writes and copies so the replay can run against a recording writer.
 */
import path from 'node:path';
import type {Probe} from './launch';
import type {TextFileWriter} from './filmstrip-persistence';
import {serializeEvidence} from './palette-archive';
import {paletteInput, standaloneReplay} from './palette-input';
import type {Reading, RawCapture, JournalledCapture} from './palette-policy';
import {
  classifyRestore,
  pollPaletteRestore,
  restoreReport,
  InterruptedRestore,
  type Evidence,
  type RecordRestore,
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
): (samples: Evidence) => Promise<void> {
  return (samples) => write(path.join(destination, 'palette.json'), serializeEvidence({...metadata, ...samples}));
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
    await write(path.join(destination, `${reading.id}.json`), serializeEvidence({...reading, pendingDecode: true}));
  }

  const persist = async (sample: Reading | RestoreSample) => {
    await write(path.join(destination, `${sample.id}.json`), serializeEvidence(sample));
  };
  return {
    writeInputs,
    saveRaw,
    persist,
    saveRestored: (id: string) => copy(path.join(destination, `${id}.png`), path.join(destination, 'restored.png'))
  };
}

// Each restoration owns its numbering, independent of which samples are retained.
function restorationReader(captureAndJournal: (id: string) => Promise<JournalledCapture>) {
  let ordinal = 0;
  return () => {
    ordinal += 1;
    return captureAndJournal(ordinal === 1 ? 'restored-first' : `restored-${ordinal}`);
  };
}

/** Example: a failed second poll carries the first classified sample to the report writer. */
export const recordPaletteRestore: RecordRestore = async (captureAndJournal, expected, {startedAtMs, persist}) => {
  const readNext = restorationReader(captureAndJournal);
  const samples: RestoreSample[] = [];
  const capture = async () => {
    const {reading, journalled} = await readNext();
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
};
