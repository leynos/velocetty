/** @file Refuse keybindings writes that exceed the common source-byte ceiling. */
import {admitSourceBytes} from './bounded-file-policy';
import {utf8ByteCount} from './bounded-utf8-reader';
import type {KeybindingsWriteAttempt} from './keybindings-store-reporting';

/** The refusal for an oversized proposed text, or `null` when admitted. */
export const oversizedWrite = (text: string): KeybindingsWriteAttempt | null => {
  if (admitSourceBytes(utf8ByteCount(text), 'keybindings') === 'accepted') return null;
  return {outcome: {failure: 'too-large', kind: 'failed'}, warning: {kind: 'source-too-large'}};
};
