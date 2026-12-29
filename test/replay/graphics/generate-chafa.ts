/**
 * @file Generate fixed Mandelbrot zoom images and terminal traces.
 * Write fixtures/chafa/ and its manifest for play.ts to verify and replay.
 */
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';

const destination = path.resolve(import.meta.dir, 'fixtures/chafa');
const chafa = process.env.CHAFA_BIN ?? 'chafa';
const width = 120;
const height = 54;
const frames = [2.8, 1.4, 0.7, 0.35];
const symbols = ['quad', 'sextant', 'braille', 'legacy'];
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function colour(iteration: number): [number, number, number] {
  if (iteration === 96) return [8, 10, 20];
  const band = iteration % 32;
  return [24 + band * 6, 30 + ((band * 11) % 192), 64 + ((band * 17) % 176)];
}

function pixel(x: number, y: number, span: number): [number, number, number] {
  const cr = -0.743643887037151 + ((x + 0.5) / width - 0.5) * span;
  const ci = 0.13182590420533 + (((y + 0.5) / height - 0.5) * span * height) / width;
  let zr = 0;
  let zi = 0;
  let iteration = 0;
  while (iteration < 96 && zr * zr + zi * zi <= 4) {
    const next = zr * zr - zi * zi + cr;
    zi = 2 * zr * zi + ci;
    zr = next;
    iteration++;
  }
  return colour(iteration);
}

function image(span: number): Buffer {
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`);
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [red, green, blue] = pixel(x, y, span);
      const offset = (y * width + x) * 3;
      pixels[offset] = red;
      pixels[offset + 1] = green;
      pixels[offset + 2] = blue;
    }
  }
  return Buffer.concat([header, pixels]);
}

await mkdir(destination, {recursive: true});
const framesManifest: object[] = [];
const manifest = {
  schemaVersion: 1,
  chafaVersion: '1.18.3',
  geometry: {pixels: [width, height], cells: [40, 18]},
  frames: framesManifest
};
for (const [frame, span] of frames.entries()) {
  const ppm = image(span);
  const converted = spawnSync('convert', ['ppm:-', '-strip', 'PNG24:-'], {input: ppm, maxBuffer: 2_000_000});
  if (converted.status !== 0) throw new Error(`PNG conversion: ${converted.stderr}`);
  const picture = `zoom-${frame}.png`;
  await writeFile(path.join(destination, picture), converted.stdout);
  const traces = [];
  for (const symbol of symbols) {
    const args = [
      '--format=symbols',
      `--symbols=${symbol}`,
      '--colors=256',
      '--size=40x18',
      '--dither=none',
      '--threads=1',
      path.join(destination, picture)
    ];
    const result = spawnSync(chafa, args, {encoding: 'buffer', maxBuffer: 2_000_000});
    if (result.status !== 0) throw new Error(`Chafa ${symbol}: ${result.stderr.toString()}`);
    const name = `zoom-${frame}-${symbol}.ansi`;
    await writeFile(path.join(destination, name), result.stdout);
    traces.push({symbol, path: name, sha256: digest(result.stdout)});
  }
  manifest.frames.push({span, image: picture, imageSha256: digest(converted.stdout), traces});
}
await writeFile(path.join(destination, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
