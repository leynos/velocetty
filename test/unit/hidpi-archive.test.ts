/** @file Check the historical HiDPI trials against their deduplicated PNGs and semantic snapshots. */
import {expect, test} from 'bun:test';
import {z} from 'zod';
import {fingerprint} from '../replay/compare';
import {digest} from '../replay/hidpi/raster';

const archive = (file: string) => Bun.file(new URL(`../../docs/evidence/hidpi-5.3/${file}`, import.meta.url));
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const trial = z.object({
  frames: z.array(hash).length(3),
  cells: hash,
  host: z.object({sha256: hash, width: z.number(), height: z.number()}).nullable(),
  enlarged: hash.optional()
});
const manifest = z.object({
  assets: z.record(hash, z.string()),
  trials: z.record(z.string(), trial)
});
const snapshot = z.object({
  lines: z.array(z.unknown()),
  cursor: z.array(z.number()),
  columns: z.number(),
  rows: z.number(),
  buffer: z.string(),
  scrollback: z.number()
});

test('all archived trials resolve to the recorded PNG bytes and parsed cell fingerprints', async () => {
  const {assets, trials} = manifest.parse(await archive('manifest.json').json());
  for (const [expected, file] of Object.entries(assets)) {
    expect(digest(await archive(file).bytes())).toBe(expected);
  }
  for (const {frames, cells, host, enlarged} of Object.values(trials)) {
    for (const image of frames) expect(assets).toHaveProperty(image);
    if (host) expect(assets).toHaveProperty(host.sha256);
    if (enlarged) expect(assets).toHaveProperty(enlarged);
    const state = snapshot.parse(await archive(`${cells}.json`).json());
    expect(fingerprint(state, '').cells).toBe(cells);
  }
});

test('the repeat matrix covers all launches and uses the bounded host capture', async () => {
  const {trials} = manifest.parse(await archive('manifest.json').json());
  const historical = Object.keys(trials).filter((name) => !name.startsWith('repeat-'));
  expect(historical).toHaveLength(10);
  expect(Object.keys(trials)).toHaveLength(23);
  expect(trials['host-x11']?.host).toMatchObject({width: 1536, height: 600});
  const waylandHost = trials['host-wayland']?.host;
  expect(waylandHost).toMatchObject({width: 1568, height: 692});
  expect(trials['repeat-packaged-host-wayland']?.host).toEqual(waylandHost);
  for (const build of ['dev', 'packaged']) {
    for (const backend of ['default', 'x11', 'wayland']) {
      for (const request of ['canvas', 'webgl']) {
        expect(trials[`repeat-${build}-${backend}-${request}`]).toBeDefined();
      }
    }
  }
});

test('the default Wayland report separates historical host and control evidence from the application rerun', async () => {
  const control = z.object({changed: z.number(), rejected: z.boolean()});
  const report = trial
    .extend({
      provenance: z.object({
        hostAndControl: z.literal('Ibara 2026-12-28 02:00 UTC, packaged software Canvas'),
        applicationOnlyRerun: z.literal('2e38dafa'),
        matchingTrial: z.literal('packaged-wayland')
      }),
      control
    })
    .parse(await archive('default-wayland/report.json').json());
  const recordedTrial = trial.extend({control: control.nullish()});
  const {trials} = manifest
    .extend({trials: z.record(z.string(), recordedTrial)})
    .parse(await archive('manifest.json').json());
  const matched = trials[report.provenance.matchingTrial];
  const explicit = trial.parse(await archive('wayland/report.json').json());
  expect(report.frames).toEqual(matched.frames);
  expect(report.cells).toBe(explicit.cells);
  expect(report.host).toEqual(explicit.host);
  const hostBytes = await archive('wayland/host.png').arrayBuffer();
  expect(report.host?.sha256).toBe(digest(Buffer.from(hostBytes)));
  expect(report.control).toEqual(control.parse(matched.control));
});
