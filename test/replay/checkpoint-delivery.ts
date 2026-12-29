/**
 * @file Drive a checkpoint's PTY write while observing its presentation timing.
 * The runner supplies the byte range and clock. The returned timings let the report distinguish parser lag from wall time.
 */

/** Example: writeCheckpoint(page, write, sample, now) starts the writer before sampling. */
export function writeCheckpoint<P, Delivery, Sample>(
  page: P,
  write: () => Promise<Delivery>,
  sample: (page: P, delivery: Promise<Delivery>, now: () => number) => Promise<Sample>,
  now: () => number
): Promise<Sample> {
  return sample(page, write(), now);
}
