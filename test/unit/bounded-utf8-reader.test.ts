/** @file Property and filesystem checks for bounded UTF-8 source reads. */
import {afterEach, expect, test} from 'bun:test';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import fc from 'fast-check';

import {admitSourceBytes, USER_FILE_MAX_BYTES} from '@shared/config/bounded-file-policy';
import {readBoundedUtf8, type BoundedReadFileSystem, type BoundedUtf8Read} from '../../app/config/bounded-utf8-reader';

const workspaces: string[] = [];

const temporaryFile = (): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bounded-utf8-'));
  workspaces.push(directory);
  return path.join(directory, 'source.json5');
};

afterEach(() => {
  for (const directory of workspaces.splice(0)) fs.rmSync(directory, {force: true, recursive: true});
});

test('short reads match Node decoding for arbitrary source bytes', () => {
  const filePath = temporaryFile();
  fc.assert(
    fc.property(fc.uint8Array({maxLength: 512}), fc.integer({min: 1, max: 19}), (source, cut) => {
      const bytes = Buffer.from(source);
      fs.writeFileSync(filePath, bytes);
      let consumed = 0;
      const shortReads: BoundedReadFileSystem = {
        openSync: fs.openSync,
        closeSync: fs.closeSync,
        readSync: (descriptor, buffer) => {
          const read = fs.readSync(descriptor, buffer.subarray(0, cut));
          consumed += read;
          return read;
        }
      };
      const result = readBoundedUtf8(filePath, 'config', shortReads);
      expect(result).toEqual({kind: 'text', text: bytes.toString('utf8'), bytes: bytes.length});
      expect(consumed).toBe(bytes.length);
    }),
    {numRuns: 60}
  );
});

test('near-limit short reads stay within both ceilings with one backing buffer', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('config' as const, 'keybindings' as const),
      fc.integer({min: -32, max: 32}),
      fc.integer({min: 1, max: 257}),
      (kind, distanceFromLimit, maximumRead) => {
        const limit = USER_FILE_MAX_BYTES[kind];
        const source = Buffer.alloc(limit + distanceFromLimit, 97);
        let position = 0;
        let largestReadWindow = 0;
        const backingBuffers = new Set<ArrayBufferLike>();
        const shortReads: BoundedReadFileSystem = {
          openSync: () => 7,
          closeSync: () => {},
          readSync: (_descriptor, buffer) => {
            backingBuffers.add(buffer.buffer);
            largestReadWindow = Math.max(largestReadWindow, buffer.length);
            const read = Math.min(maximumRead, buffer.length, source.length - position);
            if (read === 0) return 0;
            buffer.set(source.subarray(position, position + read));
            position += read;
            return read;
          }
        };

        const result = readBoundedUtf8('source.json5', kind, shortReads);
        const expected: BoundedUtf8Read =
          source.length > limit
            ? {kind: 'too-large', observedBytes: limit + 1}
            : {kind: 'text', text: source.toString('utf8'), bytes: source.length};

        expect(result).toEqual(expected);
        expect(position).toBe(Math.min(source.length, limit + 1));
        expect(backingBuffers.size).toBe(1);
        expect([...backingBuffers][0]?.byteLength).toBe(limit + 1);
        expect(largestReadWindow).toBeLessThanOrEqual(65_536);
      }
    ),
    {numRuns: 40}
  );
});

test('one-byte reads retain one bounded allocation near both limits', () => {
  for (const kind of ['config', 'keybindings'] as const) {
    const limit = USER_FILE_MAX_BYTES[kind];
    const source = Buffer.alloc(limit + 1, 97);
    const backingBuffers = new Set<ArrayBufferLike>();
    let position = 0;
    const singleByteReads: BoundedReadFileSystem = {
      openSync: () => 11,
      closeSync: () => {},
      readSync: (_descriptor, buffer) => {
        backingBuffers.add(buffer.buffer);
        if (position === source.length) return 0;
        buffer[0] = source[position] ?? 0;
        position += 1;
        return 1;
      }
    };

    expect(readBoundedUtf8('source.json5', kind, singleByteReads)).toEqual({
      kind: 'too-large',
      observedBytes: limit + 1
    });
    expect(position).toBe(limit + 1);
    expect(backingBuffers.size).toBe(1);
    expect([...backingBuffers][0]?.byteLength).toBe(limit + 1);
  }
});

test('accepts the exact ceiling and reads only one byte beyond it', () => {
  const filePath = temporaryFile();
  const limit = USER_FILE_MAX_BYTES.keybindings;
  const bytes = Buffer.alloc(limit + 3, 97);
  bytes.set([239, 187, 191], 0);
  fs.writeFileSync(filePath, bytes.subarray(0, limit));
  expect(readBoundedUtf8(filePath, 'keybindings')).toEqual({
    kind: 'text',
    text: bytes.subarray(0, limit).toString('utf8'),
    bytes: limit
  });

  fs.writeFileSync(filePath, bytes);
  let consumed = 0;
  const counting: BoundedReadFileSystem = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    readSync: (descriptor, buffer) => {
      const read = fs.readSync(descriptor, buffer);
      consumed += read;
      return read;
    }
  };
  expect(readBoundedUtf8(filePath, 'keybindings', counting)).toEqual({kind: 'too-large', observedBytes: limit + 1});
  expect(consumed).toBe(limit + 1);
  expect(admitSourceBytes(limit + 1, 'keybindings')).toBe('too-large');
});

test('refuses a file that grows past the ceiling during reading', () => {
  const filePath = temporaryFile();
  const limit = USER_FILE_MAX_BYTES.keybindings;
  fs.writeFileSync(filePath, Buffer.alloc(limit, 97));
  let hasGrown = false;
  let consumed = 0;
  const growing: BoundedReadFileSystem = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    readSync: (descriptor, buffer) => {
      const read = fs.readSync(descriptor, buffer.subarray(0, 17));
      consumed += read;
      if (!hasGrown) {
        fs.appendFileSync(filePath, 'b');
        hasGrown = true;
      }
      return read;
    }
  };
  expect(readBoundedUtf8(filePath, 'keybindings', growing)).toEqual({kind: 'too-large', observedBytes: limit + 1});
  expect(consumed).toBe(limit + 1);
});

test('retains BOM and replacement characters used by the old Node read', () => {
  const filePath = temporaryFile();
  const bytes = Buffer.from([239, 187, 191, 123, 255, 125]);
  fs.writeFileSync(filePath, bytes);
  expect(readBoundedUtf8(filePath, 'config')).toEqual({
    kind: 'text',
    text: fs.readFileSync(filePath, 'utf8'),
    bytes: bytes.length
  });
});

test('closes the opened handle after a read error', () => {
  const filePath = temporaryFile();
  fs.writeFileSync(filePath, 'contents');
  let closed = false;
  const broken: BoundedReadFileSystem = {
    openSync: fs.openSync,
    closeSync: (descriptor) => {
      closed = true;
      fs.closeSync(descriptor);
    },
    readSync: () => {
      throw Object.assign(new Error('read failed'), {code: 'EIO'});
    }
  };
  expect(() => readBoundedUtf8(filePath, 'config', broken)).toThrow('read failed');
  expect(closed).toBe(true);
});

test('allocates the bounded buffer before opening a file', () => {
  let openCalls = 0;
  const allocationFailure = new Error('allocation failed');
  const failingAllocator: BoundedReadFileSystem = {
    openSync: () => {
      openCalls += 1;
      return 7;
    },
    closeSync: () => {},
    readSync: () => 0,
    allocateBuffer: () => {
      throw allocationFailure;
    }
  };

  expect(() => readBoundedUtf8('source.json5', 'config', failingAllocator)).toThrow(allocationFailure);
  expect(openCalls).toBe(0);
});
