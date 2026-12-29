/** @file Check capture order, evidence side effects and the independent reference verdict. */
import {expect, test} from 'bun:test';
import {capturePass, captureReferences, persistImages} from '../replay/recap/capture';
import {recap} from '../replay/recap/frames';
import {evidence} from '../replay/recap/evidence';
import {verifyReferences} from '../replay/recap/verify';
import {identity} from './recap-fakes';

test('capture persists even an insensitive control before independent verification', async () => {
  const writes: string[] = [];
  const writer = evidence({...identity, destination: 'unused'}, async (file, data) => {
    expect(file.endsWith('references.json')).toBe(true);
    writes.push(data.toString());
  });
  const images = ['before', 'before', 'after', 'after'];
  const sent: string[] = [];
  const widths: number[] = [];
  const frame = recap()[0];
  const pictures = await captureReferences([frame], {
    resize: async (width) => {
      widths.push(width);
    },
    send: async (data) => {
      sent.push(data);
    },
    save: async () => images.shift() ?? 'extra',
    report: (pictures) => writer.report('references', {pictures})
  });
  expect(widths).toEqual([28]);
  expect(sent).toEqual([frame.start, frame.end, frame.start.slice(8), frame.end.slice(0, -8)]);
  expect(pictures).toEqual([{index: 0, before: 'before', partial: 'before', after: 'after', control: 'after'}]);
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0])).toEqual({...identity, pictures});
  for (const control of ['before', 'after']) {
    expect(() => verifyReferences([{...pictures[0], control}], true)).toThrow('Indistinguishable split paint control');
  }
  const exposed = {...pictures[0], partial: 'paint', control: 'paint'};
  expect(() => verifyReferences([exposed], true)).toThrow('Exposed a partial');
  verifyReferences([exposed], false);
  expect(writes).toHaveLength(1);
});

test('stop capture before clearing the screen and leave image writes to the caller', async () => {
  const events: string[] = [];
  const images = [
    {time: 1, base64: 'one'},
    {time: 2, base64: 'two'}
  ];
  const result = await capturePass({
    measure: async () => {
      events.push('measure');
      return 24;
    },
    collect: async () => {
      events.push('collect');
      return images;
    },
    clearScreen: async () => {
      events.push('clear');
      return {cleared: true, wrapped: false};
    }
  });
  expect(result).toEqual({measured: 24, images, wrapped: false});
  expect(events).toEqual(['measure', 'collect', 'clear']);
  const saved = await persistImages(result.images, async (base64) => {
    events.push(base64);
    return base64.toUpperCase();
  });
  expect(saved).toEqual([
    {time: 1, hash: 'ONE'},
    {time: 2, hash: 'TWO'}
  ]);
  expect(events).toEqual(['measure', 'collect', 'clear', 'one', 'two']);
});

test('a failed measurement stops capture without clearing the diagnostic screen', async () => {
  const events: string[] = [];
  const failure = capturePass({
    measure: async () => {
      throw new Error('failed');
    },
    collect: async () => {
      events.push('collect');
      return [];
    },
    clearScreen: async () => {
      events.push('clear');
      return {cleared: true, wrapped: false};
    }
  });
  await expect(failure).rejects.toThrow('failed');
  expect(events).toEqual(['collect']);
});
