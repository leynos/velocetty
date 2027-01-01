/**
 * @file Persist the first delayed image and the final measured frame.
 * run-evidence.ts delegates image retention here to keep the delayed first capture separate from the settled picture.
 */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {paintAndCaptureUntilCurrent} from './presentation';
/** Example: retainFrame(directory, 'cleanup', frame) writes a bounded pair of images. */
export async function retainFrame(
  directory: string,
  id: string,
  frame: Awaited<ReturnType<typeof paintAndCaptureUntilCurrent>>
) {
  if (frame.delayed) await writeFile(path.join(directory, `${id}-first.png`), frame.first);
  await writeFile(path.join(directory, `${id}.png`), frame.latest);
}
