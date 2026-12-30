/** @file Collect the untimed and paced images before applying the independent recap verdicts. */
import type {Reference} from './delivery';
import type {Frame} from './frames';

type ReferencePorts = {
  resize: (width: number) => Promise<void>;
  send: (chunk: string) => Promise<void>;
  save: () => Promise<string>;
  report: (pictures: Reference[]) => Promise<void>;
};

/** Example: save an insensitive control for triage before verifyReferences rejects it. */
export async function captureReferences(frames: readonly Frame[], {resize, send, save, report}: ReferencePorts) {
  const pictures: Reference[] = [];
  for (const {index, cols, start, end} of frames) {
    await resize(cols);
    const before = await save();
    await send(start);
    const partial = await save();
    await send(end);
    const after = await save();
    // Paint the same first chunk without synchronization, then restore the completed scene.
    await send(start.replace('\x1B[?2026h', ''));
    const control = await save();
    await send(end.replace('\x1B[?2026l', ''));
    pictures.push({index, before, partial, after, control});
  }

  await report(pictures);
  return pictures;
}

type Image = {time: number; base64: string};
type PassPorts<T> = {
  measure: () => Promise<T>;
  collect: () => Promise<Image[]>;
  clearScreen: () => Promise<{cleared: true; wrapped: boolean}>;
};

/** Example: finish collection even on a rejected measurement and clear only on success. */
export async function capturePass<T>({measure, collect, clearScreen}: PassPorts<T>) {
  let measured;
  let images;
  try {
    measured = await measure();
  } finally {
    images = await collect();
  }
  const {wrapped} = await clearScreen();
  return {measured, images, wrapped};
}

/** Example: save repeated callbacks in capture order before classifying the hashes. */
export function persistImages(images: readonly Image[], saveImage: (base64: string) => Promise<string>) {
  return Promise.all(images.map(async ({time, base64}) => ({time, hash: await saveImage(base64)})));
}
