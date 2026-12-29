/**
 * @file Assign palette evidence paths and persist raw captures before decoding.
 * The CLI supplies all writes and copies so the replay can run against a recording writer.
 */
import path from 'node:path';
import type {Probe} from './launch';
import type {TextFileWriter} from './filmstrip-persistence';
import type {PalettePorts} from './palette-replay';
import {paletteInput, standaloneReplay} from './palette-input';
import type {RawCapture} from './palette-policy';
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
