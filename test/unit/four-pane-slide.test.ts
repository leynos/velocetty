/** @file Reproduce partial dashboard painting without combining separate observations. */
import {expect, test} from 'bun:test';
import {waitForSlide} from '../replay/four-pane/interaction';

function sequence(frames: {elapsed: number; observed: boolean; cells: number[]}[]) {
  let index = 0;
  return waitForSlide(
    async () => {
      const frame = frames.at(index);
      if (!frame) throw new Error('Unexpected extra dashboard capture');
      return frame;
    },
    async () => {
      index++;
    }
  );
}

test('a complete later frame retains its actual latency and the partial first attempt', async () => {
  const {frame, attempts} = await sequence([
    {elapsed: 70, observed: false, cells: [31]},
    {elapsed: 144, observed: true, cells: [31, 32]}
  ]);
  expect(attempts).toEqual([
    {elapsed: 70, observed: false},
    {elapsed: 144, observed: true}
  ]);
  expect(frame.cells).toEqual([31, 32]);
  expect(frame.elapsed).toBe(144);
});

test('partial frames remain incomplete even when their union covers every cell', async () => {
  const {frame} = await sequence([
    {elapsed: 70, observed: false, cells: [31]},
    {elapsed: 900, observed: false, cells: [32]}
  ]);
  expect(frame.observed).toBe(false);
  expect(frame.cells).toEqual([32]);
});
