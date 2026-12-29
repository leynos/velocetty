/** @file Decode application PNGs and render a validated enlarged control with Electron. */
import type {ElectronApplication} from 'playwright';
import {verifyReference, type Comparison} from './decision';
import {doubled} from './raster';
/** Example: decodeInApp(app, png) uses Electron's existing PNG decoder and can fail on invalid PNG data or IPC errors. */
export async function decodeInApp(app: ElectronApplication, png: Buffer) {
  const frame = await app.evaluate(({nativeImage}, bytes) => {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes, 'base64'));
    if (image.isEmpty()) throw new Error('Invalid PNG');
    return {...image.getSize(), data: image.toBitmap().toString('base64')};
  }, png.toString('base64'));
  return {...frame, data: Buffer.from(frame.data, 'base64')};
}

/** Example: negativeControl(app, info, png, trial) supplies a checked 1× reference for a 2× run. */
export async function negativeControl(app: ElectronApplication, info: unknown, png: Buffer, trial: Comparison) {
  verifyReference(info, png, trial);
  const image = doubled(await decodeInApp(app, png));
  const encoded = await app.evaluate(
    ({nativeImage}, {width, height, data}) => {
      return nativeImage.createFromBitmap(Buffer.from(data, 'base64'), {width, height}).toPNG().toString('base64');
    },
    {...image, data: image.data.toString('base64')}
  );
  return {image, png: Buffer.from(encoded, 'base64')};
}
