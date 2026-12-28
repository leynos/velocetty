/**
 * @file Compare a settled screenshot and sample earlier paint opportunities independently.
 * run.ts uses these crops to distinguish a stale frame from a parser failure and to
 * exercise the negative controls.
 */
import {createHash} from 'node:crypto';
import type {Page} from 'playwright';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {assertFrame, fingerprint, ReplayMismatch} from './compare';
import type {Sample} from './recovery-evidence';
import {snapshot, corruptCell, countWrites} from './probe';

/** Example: digest(frame) computes a stable picture identifier. */
export const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** Treat every calibrated picture as current when counting delayed frames. */
export const isDelayedFrame = (hash: string, accepted: readonly string[]) => !accepted.includes(hash);

/** Example: paint(page) gives Chromium a presentation opportunity. */
export async function paint(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}

/** Example: picture(page) captures only the original pane, including its opacity. */
export async function picture(page: Page) {
  const clip = await page.locator('[data-e2e-restore-terminal="original"] .xterm-screen').boundingBox();
  if (!clip) throw new Error('Original terminal is not presented');
  return page.screenshot({clip, timeout: 5000});
}

/** Example: sampleDelivery(page, write, now) observes the compositor while the writer is running. */
export async function sampleDelivery<T>(page: Page, write: Promise<T>, now: () => number) {
  let done = false;
  const settled = write.finally(() => {
    done = true;
  });
  const frames = async () => {
    const samples = [];
    do {
      const frame = await picture(page);
      const writeCount = await countWrites(page);
      samples.push({hash: digest(frame), writeCount, elapsed: now() - started});
      if (done && samples.length >= 2) break;
    } while (samples.length < 8);
    return samples;
  };
  const started = now();
  const [schedule, filmstrip] = await Promise.all([settled, frames()]);
  return {schedule, filmstrip};
}

/** Example: captureFrame(page, hash) reads the settled frame and any preceding delayed image. */
export async function captureFrame(page: Page, accepted: readonly string[]) {
  return captureUntilCurrent(async () => {
    await paint(page);
    return picture(page);
  }, accepted);
}

const maximumFrameReads = 12;
const needsAnotherFrame = (image: Buffer, accepted: readonly string[], attempts: number) =>
  attempts < maximumFrameReads && isDelayedFrame(digest(image), accepted);

/** Example: two stale reads followed by a current frame require three attempts. */
export async function captureUntilCurrent(read: () => Promise<Buffer>, accepted: readonly string[]) {
  const first = await read();
  const delayed = isDelayedFrame(digest(first), accepted);
  let latest = first;
  let attempts = 1;
  // A parser-complete buffer can still be waiting for a compositor frame.
  // Keep the exact pixel oracle and bound the observation window.
  while (needsAnotherFrame(latest, accepted, attempts)) {
    latest = await read();
    attempts += 1;
  }
  return {first, latest, delayed, attempts, picture: digest(latest)};
}

/** Sample bounded paint opportunities immediately after a pane becomes visible. */
export async function sampleRestoreFrames(
  page: Page,
  started: number,
  retain: (sample: Sample) => Promise<void>,
  now: () => number
) {
  const frames = [];
  for (let index = 0; index < 8; index += 1) {
    await paint(page);
    const image = await picture(page);
    const frame = {image, hash: digest(image), elapsed: now() - started};
    await retain(frame);
    frames.push(frame);
  }
  return frames;
}

/** Example: retainFrame(directory, 'cleanup', frame) writes a bounded pair of images. */
export async function retainFrame(directory: string, id: string, frame: Awaited<ReturnType<typeof captureFrame>>) {
  if (frame.delayed) await writeFile(path.join(directory, `${id}-first.png`), frame.first);
  await writeFile(path.join(directory, `${id}.png`), frame.latest);
}

function rejectFault(id: string, expected: ReturnType<typeof fingerprint>, actual: ReturnType<typeof fingerprint>) {
  try {
    assertFrame(id, expected, actual);
  } catch (error) {
    if (error instanceof ReplayMismatch) return error.difference;
    throw error;
  }
  throw new Error(`Fault escaped at ${id}`);
}

/** Example: writeFinalNegativeControls(page) must detect both a changed cell and a retained pre-write frame. */
export async function writeFinalNegativeControls(page: Page) {
  const state = await snapshot(page);
  const old = await picture(page);
  const reference = fingerprint(state, digest(old));
  await corruptCell(page);
  const changed = await snapshot(page);
  await paint(page);
  const fresh = await picture(page);
  const corrupted = rejectFault('corrupt-cell', reference, fingerprint(changed, digest(old)));
  const stale = rejectFault('stale-frame', fingerprint(changed, digest(fresh)), fingerprint(changed, digest(old)));
  if (!corrupted.cells || corrupted.picture) throw new Error('Corrupted cell escaped');
  if (stale.cells || !stale.picture) throw new Error('Stale frame escaped');
  return {corrupted, stale};
}
