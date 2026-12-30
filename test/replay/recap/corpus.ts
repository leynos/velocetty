/** @file Build the #341 one-way corpus from the pinned offline recap frames. */
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {recap} from './frames';

const marker = 'BAUD-RECAP-FINAL-8C72';
const enterAlternateScreen = '\x1B[?1049h\x1B[?25l';
const markFinalFrame = `\x1B]2;${marker}\x07`;

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Example: frame eight ends at a verified prefix before the narrow viewport begins. */
export function recapCorpus() {
  const frames = recap();
  const parts = frames.flatMap((frame) => [
    Buffer.from((frame.index === 0 ? enterAlternateScreen : '') + frame.start),
    Buffer.from(frame.end + (frame.index === frames.length - 1 ? markFinalFrame : ''))
  ]);
  const bytes = Buffer.concat(parts);
  let offset = 0;
  const chunks = parts.map((part, index) => {
    const chunk = {offset, length: part.length, atMs: Math.floor((Math.floor(index / 2) * 1000) / 60)};
    offset += part.length;
    return chunk;
  });
  const expectedCheckpoints = frames.map((frame) => {
    const chunk = chunks[frame.index * 2 + 1];
    const byteOffset = chunk.offset + chunk.length;
    return {
      id: `recap-${String(frame.index).padStart(2, '0')}`,
      byteOffset,
      prefixSha256: sha256(bytes.subarray(0, byteOffset))
    };
  });
  return {
    bytes,
    manifest: {
      schemaVersion: 1,
      id: 'recap-v1',
      sourceRevision: 'codex-recap-4c4bec5c-original-cell-fixture-v1',
      licence: 'Apache-2.0',
      redistribution: 'permitted',
      kind: 'one_way',
      rawBytes: {path: 'trace.bin', length: bytes.length, sha256: sha256(bytes)},
      geometry: {columns: 28, rows: 9},
      terminalCapabilities: ['alternate-screen', 'autowrap', 'synchronized-output', 'true-colour', 'utf8'],
      seed: 352,
      clock: {origin: '2026-01-01T00:00:00.000Z', tickMs: 1},
      inputEvents: [],
      chunks,
      expectedCheckpoints,
      finalSentinel: marker
    }
  } as const;
}

/** Re-time byte cuts. Example: recapSchedule(chunks, 0) gives every chunk time zero. */
export function recapSchedule(chunks: ReturnType<typeof recapCorpus>['manifest']['chunks'], rate: number) {
  return chunks.map((chunk, index) => ({
    ...chunk,
    atMs: rate === 0 ? 0 : Math.floor((Math.floor(index / 2) * 1000) / rate)
  }));
}

/** Write the #341 corpus. Example: writeRecapCorpus('fixtures/recap-v1') writes both files. */
export async function writeRecapCorpus(directory: string) {
  const {bytes, manifest} = recapCorpus();
  await mkdir(directory, {recursive: true});
  await writeFile(path.join(directory, 'trace.bin'), bytes);
  await writeFile(path.join(directory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

if (import.meta.main) {
  const directory = process.argv[2];
  if (!directory) throw new Error('Pass the recap corpus directory');
  await writeRecapCorpus(directory);
}
