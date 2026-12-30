/** @file Check Chafa fixture generation without requiring either external binary. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {zoomSpans, image, convertPng, renderTrace, buildManifest} from '../../replay/graphics/generate-chafa';
import manifest from '../../replay/graphics/fixtures/chafa/manifest.json';

const fixture = (name: string) => readFile(path.join(import.meta.dir, '../../replay/graphics/fixtures/chafa', name));

test('the raw zoom, PNG converter and pinned Chafa arguments are reproducible', () => {
  const ppm = image(2.8);
  const converted = convertPng(ppm, (command, args, {input}) => {
    expect(command).toBe('convert');
    expect(args).toEqual(['ppm:-', '-strip', 'PNG24:-']);
    expect(input).toBe(ppm);
    return {status: 0, stdout: Buffer.from('PNG'), stderr: Buffer.alloc(0)};
  });
  expect(converted.toString()).toBe('PNG');
  const trace = renderTrace(
    'pinned-chafa',
    (command, args) => {
      expect(command).toBe('pinned-chafa');
      expect(args).toEqual([
        '--format=symbols',
        '--symbols=quad',
        '--colors=256',
        '--size=40x18',
        '--dither=none',
        '--threads=1',
        'zoom-0.png'
      ]);
      return {status: 0, stdout: Buffer.from('ANSI'), stderr: Buffer.alloc(0)};
    },
    'zoom-0.png',
    'quad'
  );
  expect(trace.toString()).toBe('ANSI');
});

const failed = () => ({status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('failed')});

test('a failed conversion or renderer reports the failing stage', () => {
  expect(() => convertPng(Buffer.alloc(0), failed)).toThrow('PNG conversion: failed');
  expect(() => renderTrace('chafa', failed, 'zoom-0.png', 'quad')).toThrow('Chafa quad: failed');
});

test('the manifest builder reproduces all reviewed image and trace digests', async () => {
  const generated = await Promise.all(
    manifest.frames.map(async (frame) => {
      const traces = await Promise.all(
        frame.traces.map(async (trace) => ({
          symbol: trace.symbol,
          path: trace.path,
          bytes: await fixture(trace.path)
        }))
      );
      return {span: frame.span, image: frame.image, png: await fixture(frame.image), traces};
    })
  );
  expect(buildManifest(generated)).toEqual(manifest);
});

test('the configured zooms reproduce their independent PPM digests', () => {
  expect(zoomSpans).toEqual([2.8, 1.4, 0.7, 0.35]);
  const hashes = zoomSpans.map((span) => createHash('sha256').update(image(span)).digest('hex'));
  expect(hashes).toEqual([
    '28ece174803321d3f57cda14144313967a5aa17a63c63ed551c7ac1d649086af',
    'b50e76da6b863ee335bd224db0b40a200848b51671e94cca2240688a8cebcf8a',
    '89a5af360d796ec24ba8988b62e96347eef21e6d700329c681b133397626a183',
    'cbdc7e43fe37c14033a49877c0a7fda096bb586860de8803d6005a077ed8c423'
  ]);
});
