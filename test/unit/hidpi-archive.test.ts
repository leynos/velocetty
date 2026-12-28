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
  host: z.object({sha256: hash}).nullable(),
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

test('all ten trials resolve to the recorded PNG bytes and parsed cell fingerprints', async () => {
  const {assets, trials} = manifest.parse(await archive('manifest.json').json());
  expect(Object.keys(trials)).toHaveLength(10);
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
