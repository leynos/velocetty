/** @file Check delivery partitions, pacing order and content addressing over generated inputs. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {classify, delivery} from '../replay/recap/delivery';
import {measure} from '../replay/recap/measure';
import {evidence} from '../replay/recap/evidence';
import {recap, rates} from '../replay/recap/frames';
import {fakeDriver, identity} from './recap-fakes';

test('arbitrary duplicate and unknown callbacks partition the distinct reference images', () => {
  const sets = fc.uniqueArray(fc.string(), {minLength: 1, maxLength: 32});
  const captures = fc.array(fc.nat());
  fc.assert(
    fc.property(sets, captures, (references, indices) => {
      const captured = indices.map((i) => references[i % (references.length + 1)] ?? 'unknown');
      const result = delivery(references, captured);
      const expected = captured.map((hash) => (references.includes(hash) ? references.indexOf(hash) : null));
      expect(result.matched).toEqual(expected);
      const found = new Set(expected.filter((i) => i !== null));
      expect(result.distinct).toBe(found.size);
      expect(result.missing).toEqual(references.flatMap((_, i) => (found.has(i) ? [] : [i])));
      expect(result.distinct + result.missing.length).toBe(references.length);
      expect(() => delivery([...references, references[0]], captured)).toThrow('Indistinguishable reference frames');
    }),
    {numRuns: fastCheckRunCount()}
  );
}, 30_000);

const options = {numRuns: fastCheckRunCount()};

test('classification partitions callbacks with completed images first, then transitions', () => {
  const sets = fc.uniqueArray(fc.string(), {minLength: 2, maxLength: 20});
  const positions = fc.array(fc.nat(), {maxLength: 40});
  fc.assert(
    fc.property(sets, positions, (hashes, indices) => {
      const refs = hashes.map((value, index) => ({
        index,
        after: `full:${value}`,
        before: `before:${value}`,
        partial: 'held',
        control: index === 0 ? `before:${value}` : `control:${value}`
      }));
      const pool = refs.flatMap((frame) => [frame.after, frame.before, frame.control, 'unknown']);
      const captured = [refs[0].control, refs[0].after, ...indices.map((i) => pool[i % pool.length])];
      const result = classify(refs, captured);
      expect(result.transition).toContain(0);
      for (const [i, hash] of captured.entries()) {
        const categories = [
          result.matched[i] !== null,
          result.transition.includes(i),
          result.partial.includes(i),
          result.unresolved.includes(i)
        ];
        expect(categories.filter(Boolean)).toHaveLength(1);
        const complete = refs.findIndex((frame) => frame.after === hash);
        if (complete !== -1) expect(result.matched[i]).toBe(complete);
        else if (refs.some((frame) => frame.before === hash)) expect(result.transition).toContain(i);
        else if (refs.some((frame) => frame.control === hash)) expect(result.partial).toContain(i);
        else expect(result.unresolved).toContain(i);
      }
    }),
    options
  );
}, 30_000);

test('every parser callback follows submission and precedes the next write across all rates', async () => {
  const available = recap().map((frame) => ({...frame, cols: 3, lines: ['abc', 'def']}));
  const counts = fc.integer({min: 1, max: available.length});
  const speeds = fc.constantFrom(...rates);
  await fc.assert(
    fc.asyncProperty(counts, speeds, async (count, rate) => {
      const {driver} = fakeDriver();
      const frames = available.slice(0, count);
      const {parsed, submitted, renders} = await measure({frames, rate, driver});
      expect(submitted).toHaveLength(count * 2);
      expect(parsed).toHaveLength(count * 2);
      expect(renders.map((sample) => sample.time)).toEqual(parsed);
      for (const [i, time] of submitted.entries()) {
        expect(time).toBeLessThanOrEqual(parsed[i]);
        if (i + 1 < submitted.length) expect(parsed[i]).toBeLessThanOrEqual(submitted[i + 1]);
        if (rate > 0) expect(time).toBeGreaterThanOrEqual((frames[Math.floor(i / 2)].index * 1000) / rate);
      }
    }),
    options
  );
}, 30_000);

test('each unique decoded image digest is written once across duplicate concurrent callbacks', async () => {
  const images = fc.uint8Array({maxLength: 64}).map((bytes) => Buffer.from(bytes).toString('base64'));
  const sequences = fc.array(images, {maxLength: 20});
  await fc.assert(
    fc.asyncProperty(sequences, async (sequence) => {
      const writes: string[] = [];
      const writer = evidence({...identity, destination: 'unused'}, async (file) => {
        writes.push(file);
      });
      const callbacks = [...sequence, ...sequence.toReversed()];
      const hashes = callbacks.map((data) => createHash('sha256').update(data, 'base64').digest('hex'));
      const actual = await Promise.all(callbacks.map((data) => writer.saveImage(data)));
      expect(actual).toEqual(hashes);
      expect(writes).toHaveLength(new Set(hashes).size);
    }),
    options
  );
}, 30_000);
