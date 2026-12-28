/**
 * @file Exercise native Linux artwork generation with both selected ICNS variants.
 * The helper runs in Electron's headless main process and retains all source sizes.
 */
import {expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const iconSizes = [16, 32, 48, 64, 96, 128, 256, 512, 1024];
const embeddedSizes = [32, 64, 128, 256, 512, 1024];
const sourceSizes = new Map([
  ['ic11', 32],
  ['ic12', 64],
  ['ic07', 128],
  ['ic13', 256],
  ['ic14', 512],
  ['ic10', 1024]
]);

function embeddedPngs(source: string) {
  const contents = readFileSync(source);
  const images = new Map<number, Buffer>();
  let offset = 8;
  while (offset < contents.length) {
    const type = contents.subarray(offset, offset + 4).toString('ascii');
    const length = contents.readUInt32BE(offset + 4);
    const size = sourceSizes.get(type);
    if (size !== undefined) images.set(size, contents.subarray(offset + 8, offset + length));
    offset += length;
  }
  return images;
}

function renderIconSet(source: string, output: string) {
  const electron = path.resolve('node_modules/electron/dist/electron');
  const renderer = path.resolve('bin/package-linux/render-icons.mjs');
  return Bun.spawnSync([
    electron,
    '--no-sandbox',
    '--disable-gpu',
    '--ozone-platform=headless',
    renderer,
    source,
    output
  ]);
}

function renderVariant(name: string, source: string, output: string) {
  const destination = path.join(output, name);
  const result = renderIconSet(source, destination);
  expect(result.exitCode).toBe(0);
  const images = new Map<number, Buffer>();
  for (const size of iconSizes) {
    const png = readFileSync(path.join(destination, `icon_${size}.png`));
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.readUInt32BE(16)).toBe(size);
    expect(png.readUInt32BE(20)).toBe(size);
    images.set(size, png);
  }
  const embedded = embeddedPngs(source);
  for (const size of embeddedSizes) {
    const actual = images.get(size);
    const expected = embedded.get(size);
    if (!actual || !expected) throw new Error(`Missing embedded ${size}x${size} icon`);
    expect(actual.equals(expected)).toBe(true);
  }
  return images;
}

function expectVariantsDiffer(variants: Map<string, Map<number, Buffer>>) {
  const standard = variants.get('standard');
  const canary = variants.get('canary');
  if (!standard || !canary) throw new Error('Both icon variants must be rendered');
  for (const size of iconSizes) {
    expect(Buffer.compare(standard.get(size) ?? Buffer.alloc(0), canary.get(size) ?? Buffer.alloc(0))).not.toBe(0);
  }
}

test.skipIf(process.platform !== 'linux')(
  'renders every package icon from standard and canary ICNS artwork',
  () => {
    const output = mkdtempSync(path.join(tmpdir(), 'velocetty-package-icons-'));
    try {
      // The canary build replaces the working copy before packaging.
      const standard = path.join(output, 'standard.icns');
      const tracked = Bun.spawnSync(['git', 'show', 'HEAD:build/icon.icns']);
      expect(tracked.exitCode).toBe(0);
      writeFileSync(standard, tracked.stdout);
      const variants = new Map<string, Map<number, Buffer>>();
      for (const [name, source] of [
        ['standard', standard],
        ['canary', 'build/canary.icns']
      ] as const) {
        variants.set(name, renderVariant(name, source, output));
      }
      expectVariantsDiffer(variants);
    } finally {
      rmSync(output, {recursive: true, force: true});
    }
  },
  {timeout: 15_000}
);

test.skipIf(process.platform !== 'linux')('rejects a truncated embedded PNG before rendering any sizes', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'velocetty-incomplete-icon-'));
  try {
    const source = path.join(root, 'incomplete.icns');
    const contents = Buffer.from('icns0000ic110000');
    contents.writeUInt32BE(contents.length, 4);
    contents.writeUInt32BE(8, 12);
    writeFileSync(source, contents);
    const result = renderIconSet(source, path.join(root, 'icons'));
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain('Expected a PNG payload in the ic11 ICNS chunk');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
