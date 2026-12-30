/** @file Check Wayland evidence is stable across stream chunking and detachment. */
import {expect, test} from 'bun:test';
import {PassThrough} from 'node:stream';
import fc from 'fast-check';
import {observeWayland} from '../replay/hidpi/display';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const identifier = fc.integer({min: 1, max: 12});
const scale = fc.integer({min: 1, max: 4});
const outputScaleLine = fc
  .record({id: identifier, scale, padding: fc.integer({min: 0, max: 1200})})
  .map(({id, scale: value, padding}) => `wl_output@${id}.scale(${value})${'x'.repeat(padding)}`);
const surfaceScaleLine = fc
  .record({id: identifier, scale})
  .map(({id, scale: value}) => `wl_surface@${id}.set_buffer_scale(${value})`);
const attachLine = fc
  .record({id: identifier, buffer: identifier})
  .map(({id, buffer}) => `wl_surface#${id}.attach(wl_buffer#${buffer}, 0, 0)`);
const registryLine = fc
  .record({id: identifier, version: fc.integer({min: 1, max: 8})})
  .map(({id, version}) => `wl_registry@${id}.global(3, "wl_output", ${version})`);
const protocolLine = fc.oneof(
  outputScaleLine,
  surfaceScaleLine,
  attachLine,
  registryLine,
  fc.constant('xdg_toplevel@3.set_title("private")')
);

function protocolText(lines: readonly string[]): string {
  return `${lines.join('\n')}\n`;
}

function splitByLengths(text: string, lengths: readonly number[]): string[] {
  const chunks: string[] = [];
  let offset = 0;
  for (const length of lengths) {
    if (offset >= text.length) break;
    const next = Math.min(offset + length, text.length);
    chunks.push(text.slice(offset, next));
    offset = next;
  }
  if (offset < text.length) chunks.push(text.slice(offset));
  return chunks;
}

function readWayland(chunks: readonly string[]) {
  const input = new PassThrough();
  const observation = observeWayland(input);
  for (const chunk of chunks) input.write(chunk);
  const evidence = observation.read();
  observation.dispose();
  return evidence;
}

// The other generated lines use scales 1–4, so this fact identifies the trial.
const sentinel = fc.integer({min: 5, max: 9});
const scaleFact = (value: number) => `wl_output@3.scale(${value})`;
const chunkingCase = fc
  .tuple(sentinel, fc.array(protocolLine, {minLength: 1, maxLength: 8}))
  .chain(([value, lines]) => {
    const text = protocolText([...lines, scaleFact(value)]);
    return fc
      .record({
        split: fc.integer({min: 0, max: text.length}),
        lengths: fc.array(fc.integer({min: 1, max: 257}), {minLength: 1, maxLength: 24})
      })
      .map(({split, lengths}) => ({
        text,
        value,
        split,
        chunks: splitByLengths(text, lengths)
      }));
  });

test('Wayland facts do not depend on protocol stream chunk boundaries', () => {
  fc.assert(
    fc.property(chunkingCase, ({text, value, split, chunks}) => {
      const expected = readWayland([text]);
      expect(expected.scales.filter((entry) => entry > 4)).toEqual([value]);
      expect(readWayland([text.slice(0, split), text.slice(split)])).toEqual(expected);
      expect(readWayland(chunks)).toEqual(expected);
    }),
    {numRuns: fastCheckRunCount(), seed: 4_602_026}
  );
});

test('detached Wayland listeners stop recording generated later protocol lines', () => {
  fc.assert(
    fc.property(
      fc.array(protocolLine, {minLength: 0, maxLength: 8}),
      fc.array(protocolLine, {minLength: 1, maxLength: 8}),
      sentinel,
      (beforeLines, afterLines, value) => {
        const input = new PassThrough();
        const observation = observeWayland(input);
        input.write(protocolText([...beforeLines, scaleFact(value)]));
        const before = observation.read();
        expect(before.scales.filter((entry) => entry > 4)).toEqual([value]);
        observation.dispose();
        input.write(protocolText([...afterLines, scaleFact(10)]));
        expect(observation.read()).toEqual(before);
        expect(input.listenerCount('data')).toBe(0);
      }
    ),
    {numRuns: fastCheckRunCount(), seed: 4_602_027}
  );
});
