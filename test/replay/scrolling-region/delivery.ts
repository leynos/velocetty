/** @file Transfer PTY blocks in order, waiting for both the shell and the parser. */
import type {Page} from 'playwright';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {withProbe} from '../probe-handle';
import type {PtyChannel} from './channel';
import {stressChunks, type TraceStep} from './oracle';

/** Example: a pending write delays the checkpoint even if enough text has arrived. */
export function parsedLength(page: Page) {
  return withProbe(page, ({writes}) => {
    if (writes.some((sample) => sample.lag < 0)) return -1;
    return new TextEncoder().encode(writes.map((sample) => sample.data).join('')).length;
  });
}

/** Example: the shell handshake precedes the first measured byte prefix. */
export function createDelivery(channel: PtyChannel, length: () => Promise<number>, wait = waitForCondition) {
  async function send(bytes: Uint8Array, message: string) {
    await channel.send(bytes);
    await wait(channel.acknowledged, 10_000, message);
  }
  async function deliver(bytes: Uint8Array, expectedLength: number) {
    await send(bytes, 'PTY acknowledgement missing');
    await wait(async () => (await length()) >= expectedLength, 10_000, 'Parser checkpoint timed out');
  }
  async function deliverChunks(step: TraceStep, cycle: number, prior: Buffer) {
    let delivered = prior;
    const chunks = cycle < 0 ? [step.bytes] : stressChunks(step.bytes, cycle);
    for (const chunk of chunks) {
      delivered = Buffer.concat([delivered, Buffer.from(chunk)]);
      await deliver(chunk, delivered.length);
    }
    return delivered;
  }

  return {handshake: () => send(Buffer.from('REGION-PROBE'), 'PTY handshake timed out'), deliver, deliverChunks};
}
export type Delivery = ReturnType<typeof createDelivery>;
