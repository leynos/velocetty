/** @file Independent whole-byte-run oracle and generated PTY generation inputs. */
import fc from 'fast-check';
import {isString} from '../../app/utils/runtime-guards';

type StreamPart = {value: Uint8Array | string; flush: boolean};

export function expectedStream(parts: readonly StreamPart[]): string {
  // Decode whole byte runs independently of StringDecoder and timer boundaries.
  let text = '';
  let pending: Uint8Array[] = [];
  for (const {value} of parts) {
    if (isString(value)) {
      text += Buffer.concat(pending).toString('utf8') + value;
      pending = [];
    } else {
      pending.push(value);
    }
  }
  return text + Buffer.concat(pending).toString('utf8');
}

const part = fc.record({
  value: fc.oneof(fc.uint8Array({maxLength: 32}), fc.string(), fc.constantFrom('\uD83D', '\uDE00')),
  flush: fc.boolean()
});
export const generation = fc.array(part, {maxLength: 16});
