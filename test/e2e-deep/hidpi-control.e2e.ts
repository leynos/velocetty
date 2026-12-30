/** @file Exercise the enlargement oracle through Electron's real PNG and bitmap codecs. */
import {_electron} from 'playwright';
import {expect, test} from 'playwright/test';
import {createIsolatedE2EEnvironment, resolveLaunchConfig} from '../e2e/electron-e2e-helpers';
import {decodeInApp, negativeControl} from '../replay/hidpi/codec';
import {digest, doubled} from '../replay/hidpi/raster';

test('a reference PNG becomes an exact doubled bitmap after Electron re-encoding', async () => {
  test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires a Linux X11 display');
  const profile = await createIsolatedE2EEnvironment();
  const {pathToBinary, launchArgs} = resolveLaunchConfig();
  try {
    const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
    try {
      const source = {
        width: 2,
        height: 2,
        // Electron bitmaps use BGRA. Opaque, distinct corners expose a wrong
        // source, channel order or nearest-neighbour position.
        data: Buffer.from([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255])
      };
      const reference = Buffer.from(
        await app.evaluate(
          ({nativeImage}, data) =>
            nativeImage.createFromBitmap(Buffer.from(data, 'base64'), {width: 2, height: 2}).toPNG().toString('base64'),
          source.data.toString('base64')
        ),
        'base64'
      );
      const font = {family: 'DejaVu Sans Mono', size: 14};
      const trial = {font, cells: 'four distinct corners', renderer: 'canvas', zoom: 1.2};
      const info = {
        window: {scaleFactor: 1, zoom: 1.2},
        pane: {font, renderer: 'canvas'},
        cells: trial.cells,
        deviations: [0, 0],
        frames: Array.from({length: 3}, () => digest(reference))
      };

      const control = await negativeControl(app, info, reference, trial);
      const encoded = await decodeInApp(app, control.png);
      const expected = doubled(source);
      expect(control.image).toEqual(expected);
      expect(encoded).toEqual(expected);
      expect({width: control.png.readUInt32BE(16), height: control.png.readUInt32BE(20)}).toEqual({
        width: 4,
        height: 4
      });
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
});
