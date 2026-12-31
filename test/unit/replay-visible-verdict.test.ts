/**
 * @file Check that the visible pass rejects stale evidence from either oracle.
 * These cases exercise the functions used around the frame capture in run.ts,
 * independently of the timing of the Electron compositor.
 */
import {expect, test} from 'bun:test';
import {verifyDeliveredCheckpoint, checkpointPictures, verifiedVisiblePass} from '../replay/visible-verdict';
import {verify} from '../replay/compare';
import {digest} from '../replay/digest';

const point = {id: 'cleanup', prefixSha256: digest(Buffer.from('ok'))};
const state = {writes: [{data: 'ok'}]};
const signature = {cells: 'expected', picture: 'current'};
const match = {id: point.id, signature};
const baseline = [{...match, hiddenCursorPicture: 'hidden'}];

test('picture selection requires delivered bytes and a matching baseline', () => {
  expect(checkpointPictures(point.id, baseline)).toEqual(['current', 'hidden']);
  expect(() => verifyDeliveredCheckpoint(state, {...point, prefixSha256: 'wrong'})).toThrow('Delivery mismatch');
  expect(() => checkpointPictures(point.id, [])).toThrow('Missing baseline');
  expect(() => checkpointPictures('absent', baseline)).toThrow('Missing baseline');
});

test('the visible pass requires every checkpoint in order', async () => {
  expect(await verifiedVisiblePass(async () => [match], baseline)).toEqual([match]);
  await expect(verifiedVisiblePass(async () => [], baseline)).rejects.toThrow('sequence');
  await expect(verifiedVisiblePass(async () => [{...match, id: 'unexpected'}], baseline)).rejects.toThrow('sequence');
  const second = {id: 'wrapped-output', signature};
  const orderedBaseline = [...baseline, second];
  expect(await verifiedVisiblePass(async () => [match, second], orderedBaseline)).toEqual([match, second]);
  await expect(verifiedVisiblePass(async () => [second, match], orderedBaseline)).rejects.toThrow('sequence');
});

for (const field of ['picture', 'cells'] as const) {
  test(`the visible pass rejects a stale ${field} signature`, async () => {
    const stale = {...match, signature: {...signature, [field]: 'stale'}};
    await expect(verifiedVisiblePass(async () => [stale], baseline)).rejects.toThrow('mismatch');
  });
}

test('soak verification requires every checkpoint in the calibrated order', () => {
  const frameSignature = {cells: 'same', picture: 'same'};
  const start = {id: 'start', signature: frameSignature};
  const end = {id: 'end', signature: frameSignature};
  const references = [start, end];
  for (const samples of [[end], [end, start], [start, start], [start, end, end]]) {
    expect(() => verify(samples, references)).toThrow('sequence');
  }
  expect(() => verify(references, references)).not.toThrow();
});
