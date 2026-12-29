/** @file Write each distinct terminal PNG once per replay and record build identity in every report. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Probe} from '../launch';
import type {JsonObject} from '../filmstrip';

type Write = (file: string, data: Buffer | string) => Promise<void>;

/** Example: two callbacks with the same PNG share one write and the same digest. */
export function evidence(
  {destination, build, actual}: Pick<Probe, 'destination' | 'build' | 'actual'>,
  write: Write = writeFile
) {
  const images = new Map<string, Promise<void>>();
  async function saveImage(base64: string) {
    const bytes = Buffer.from(base64, 'base64');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const pending = images.get(hash) ?? write(path.join(destination, `${hash}.png`), bytes);
    images.set(hash, pending);
    await pending;
    return hash;
  }
  function report(name: string, result: JsonObject) {
    return write(path.join(destination, `${name}.json`), JSON.stringify({build, actual, ...result}, null, 2));
  }
  return {saveImage, report};
}
