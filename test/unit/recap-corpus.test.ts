/** @file Check the committed #341 recap corpus against its independent frame recipe. */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {expect, test} from 'bun:test';
import {recapCorpus, recapSchedule} from '../replay/recap/corpus';
import {recap} from '../replay/recap/frames';

const fixtureDirectory = new URL('../replay/fixtures/recap-v1/', import.meta.url);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('the committed corpus preserves all 24 #341 byte checkpoints', async () => {
  const {bytes, manifest} = recapCorpus();
  const [committedBytes, committedManifest] = await Promise.all([
    readFile(new URL('trace.bin', fixtureDirectory)),
    readFile(new URL('manifest.json', fixtureDirectory), 'utf8')
  ]);
  expect(committedBytes).toEqual(bytes);
  expect(JSON.parse(committedManifest)).toEqual(manifest);
  expect(manifest.expectedCheckpoints).toHaveLength(24);
  expect(manifest.rawBytes).toMatchObject({length: bytes.length, sha256: digest(bytes)});
  expect(bytes.toString().split(manifest.finalSentinel)).toHaveLength(2);

  let offset = 0;
  for (const chunk of manifest.chunks) {
    expect(chunk.offset).toBe(offset);
    offset += chunk.length;
  }
  expect(offset).toBe(bytes.length);
  for (const [index, point] of manifest.expectedCheckpoints.entries()) {
    expect(point.byteOffset).toBe(manifest.chunks[index * 2 + 1].offset + manifest.chunks[index * 2 + 1].length);
    expect(point.prefixSha256).toBe(digest(bytes.subarray(0, point.byteOffset)));
  }
  expect(recap()[8].cols).toBe(10);
  expect(recap()[16].cols).toBe(28);
});

test('each frame pair keeps its exact deadline and byte cuts at every playback rate', () => {
  const chunks = recapCorpus().manifest.chunks;
  for (const rate of [15, 30, 60, 0]) {
    const scheduled = recapSchedule(chunks, rate);
    expect(scheduled.map(({offset, length}) => [offset, length])).toEqual(
      chunks.map(({offset, length}) => [offset, length])
    );
    const deadlines = Array.from({length: 24}, (_, frame) => (rate === 0 ? 0 : Math.floor((frame * 1000) / rate)));
    expect(scheduled.map(({atMs}) => atMs)).toEqual(deadlines.flatMap((deadline) => [deadline, deadline]));
  }
});
