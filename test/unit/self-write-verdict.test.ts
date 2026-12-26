/**
 * @file The self-write comparison, driven with an in-memory reader.
 *
 * The verdict is a pure decision over an explicit read, so these cases cover
 * every outcome — a recorded match, a different file, an absent file, and an
 * unreadable one — without the composition root or a real file system.
 */
import {expect, test} from 'bun:test';

import {asConfigFilePath} from '../../app/config/config-file-writer';
import {selfWriteVerdict, type ConfigReader} from '../../app/config/self-write-verdict';

const hashText = (text: string): string => `hash:${text}`;

/** A reader that answers one text, or throws the errno it is given. */
const readerFor = (answer: {readonly text: string} | {readonly code: string}): ConfigReader => ({
  readText: () => {
    if ('code' in answer) {
      const error = new Error(answer.code);
      Object.assign(error, {code: answer.code});
      throw error;
    }
    return {kind: 'text', text: answer.text, bytes: Buffer.byteLength(answer.text, 'utf8')};
  }
});

const verdictWith = (answer: {readonly text: string} | {readonly code: string}, recordedHash: string | null) =>
  selfWriteVerdict({
    filePath: asConfigFilePath('/home/me/config.json5'),
    reader: readerFor(answer),
    recordedHash,
    hashText
  });

test('a file whose hash matches the writer record is a self-write', () => {
  expect(verdictWith({text: '{config: {}}'}, hashText('{config: {}}'))).toBe('self-write');
});

test('a different file or no record is external', () => {
  expect(verdictWith({text: '{config: {}}'}, hashText('{config: {fontSize: 16}}'))).toBe('external');
  expect(verdictWith({text: '{config: {}}'}, null)).toBe('external');
});

test('an absent file is external without a failure', () => {
  expect(verdictWith({code: 'ENOENT'}, hashText('anything'))).toBe('external');
});

test('a file that cannot be read reports the unreadable verdict', () => {
  expect(verdictWith({code: 'EACCES'}, hashText('anything'))).toBe('unreadable');
});

test('an oversized file cannot be acknowledged as a self-write', () => {
  expect(
    selfWriteVerdict({
      filePath: asConfigFilePath('/home/me/config.json5'),
      reader: {readText: () => ({kind: 'too-large', observedBytes: 1_048_577})},
      recordedHash: hashText('anything'),
      hashText
    })
  ).toBe('unreadable');
});
