/** @file Count decoded PTY text without allocating an encoded copy of each frame. */
import {addSourceBytes} from './output-byte-accounting';

const encoder = new TextEncoder();
// Each call is synchronous. No consumer sees the scratch bytes.
const storage = new Uint8Array(8192);

/** Example: utf8ByteLength('é😀') returns 6. A lone surrogate counts as U+FFFD. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  let index = 0;
  while (index < text.length) {
    const {read, written} = encoder.encodeInto(text.slice(index), storage);
    index += read;
    bytes = addSourceBytes(bytes, written);
  }
  return bytes;
}
