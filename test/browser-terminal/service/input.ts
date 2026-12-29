/**
 * @file Bound unacknowledged input to one credit window per pane.
 * The browser splits a paste into ordered frames. The Linux writer returns
 * credit for bytes accepted by the PTY, independently of shell output.
 */
import {initialCredit, maxPayload} from './protocol';

/** Example: send a paste through enqueue, then return input credit through acknowledge. */
export function inputWindow(send: (bytes: Uint8Array) => void) {
  let available = initialCredit;
  let pending = new Uint8Array();

  const canDrain = () => available > 0 && pending.length > 0;
  const backlogWouldOverflow = (incoming: number) => incoming > available + initialCredit - pending.length;
  const isValidAcknowledgement = (count: number) => {
    if (!Number.isSafeInteger(count)) return false;
    if (count <= 0) return false;
    return count <= initialCredit - available;
  };

  function takeFrame() {
    const frame = pending.subarray(0, Math.min(available, maxPayload));
    pending = pending.subarray(frame.length);
    available -= frame.length;
    return frame;
  }

  function drain() {
    while (canDrain()) send(takeFrame());
  }
  return {
    enqueue(bytes: Uint8Array) {
      if (backlogWouldOverflow(bytes.length)) throw new Error('Input backlog full');
      const next = new Uint8Array(pending.length + bytes.length);
      next.set(pending);
      next.set(bytes, pending.length);
      pending = next;
      drain();
    },
    acknowledge(count: number) {
      if (!isValidAcknowledgement(count)) throw new Error('Invalid input credit');
      available += count;
      drain();
    }
  };
}
