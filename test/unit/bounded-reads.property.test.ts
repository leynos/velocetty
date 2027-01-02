/** @file Generated checks for bounded reads, stale stamps, and refused reloads. */
import {afterEach, expect, test} from 'bun:test';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import fc from 'fast-check';

import {USER_FILE_MAX_BYTES} from '@shared/config/bounded-file-policy';
import {readBoundedUtf8, type BoundedReadFileSystem, type BoundedUtf8Read} from '../../app/config/bounded-utf8-reader';
import {createWatchedFileReconciler, type StatFile, type WatchedFileStamp} from '../../app/config/watched-file-stamp';
import {createConfigImportHarness} from '../testUtils/config-import-harness';

const temporaryDirectories: string[] = [];

/** Creates a real source path owned by the test. */
const temporarySource = (): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bounded-property-'));
  temporaryDirectories.push(directory);
  return path.join(directory, 'source.json5');
};

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, {force: true, recursive: true});
  }
});

const growthCaseArbitrary = fc.record({
  kind: fc.constantFrom('config' as const, 'keybindings' as const),
  tailBytes: fc.integer({min: 0, max: 64}),
  repeatedBytes: fc.uint8Array({minLength: 1, maxLength: 12}),
  appendedBytes: fc.uint8Array({minLength: 1, maxLength: 64}),
  maximumRead: fc.integer({min: 1, max: 257})
});

test('generated growth reads agree with the byte-array admission reference', () => {
  const filePath = temporarySource();
  fc.assert(
    fc.property(growthCaseArbitrary, ({kind, tailBytes, repeatedBytes, appendedBytes, maximumRead}) => {
      const limit = USER_FILE_MAX_BYTES[kind];
      const initial = Buffer.alloc(limit - tailBytes);
      for (let index = 0; index < initial.length; index += 1) {
        initial[index] = repeatedBytes[index % repeatedBytes.length] ?? 0;
      }
      const growth = Buffer.from(appendedBytes);
      const reference = Buffer.concat([initial, growth]);
      fs.writeFileSync(filePath, initial);

      let appended = false;
      let consumed = 0;
      let closeCount = 0;
      const growingFile: BoundedReadFileSystem = {
        openSync: fs.openSync,
        closeSync: (descriptor) => {
          closeCount += 1;
          fs.closeSync(descriptor);
        },
        readSync: (descriptor, buffer) => {
          const read = fs.readSync(descriptor, buffer.subarray(0, maximumRead));
          consumed += read;
          if (!appended) {
            fs.appendFileSync(filePath, growth);
            appended = true;
          }
          return read;
        }
      };

      const result = readBoundedUtf8(filePath, kind, growingFile);
      const expected: BoundedUtf8Read =
        reference.length > limit
          ? {kind: 'too-large', observedBytes: limit + 1}
          : {kind: 'text', text: reference.toString('utf8'), bytes: reference.length};

      expect(result).toEqual(expected);
      expect(consumed).toBe(Math.min(reference.length, limit + 1));
      expect(closeCount).toBe(1);
    }),
    {numRuns: 30, seed: 399_361}
  );
});

const readFailureCaseArbitrary = fc.record({
  bytes: fc.uint8Array({minLength: 300, maxLength: 512}),
  failureAfter: fc.integer({min: 0, max: 256}),
  maximumRead: fc.integer({min: 1, max: 41})
});

test('generated read failures propagate after the reference prefix and close once', () => {
  const filePath = temporarySource();
  fc.assert(
    fc.property(readFailureCaseArbitrary, ({bytes, failureAfter, maximumRead}) => {
      const source = Buffer.from(bytes);
      fs.writeFileSync(filePath, source);
      const failure = Object.assign(new Error('generated read error'), {code: 'EIO'});
      let consumed = 0;
      let closed = 0;
      let observed = Buffer.alloc(0);
      const failingRead: BoundedReadFileSystem = {
        openSync: fs.openSync,
        closeSync: (descriptor) => {
          closed += 1;
          fs.closeSync(descriptor);
        },
        readSync: (descriptor, buffer) => {
          const remainingBeforeFailure = failureAfter - consumed;
          if (remainingBeforeFailure <= 0) {
            throw failure;
          }
          const read = fs.readSync(
            descriptor,
            buffer.subarray(0, Math.min(buffer.length, maximumRead, remainingBeforeFailure))
          );
          observed = Buffer.concat([observed, buffer.subarray(0, read)]);
          consumed += read;
          return read;
        }
      };

      expect(() => readBoundedUtf8(filePath, 'config', failingRead)).toThrow('generated read error');
      expect(observed).toEqual(source.subarray(0, failureAfter));
      expect(closed).toBe(1);
    }),
    {numRuns: 40, seed: 399_362}
  );
});

const stampArbitrary: fc.Arbitrary<WatchedFileStamp> = fc.oneof(
  fc.constant({kind: 'absent' as const}),
  fc.constant({kind: 'unreadable' as const}),
  fc.record({
    kind: fc.constant('present' as const),
    mtimeMs: fc.integer({min: 0, max: 8}),
    size: fc.integer({min: 0, max: 8})
  })
);

const stampPairListArbitrary = fc.array(fc.tuple(stampArbitrary, stampArbitrary), {minLength: 1, maxLength: 8});

/** Reference equality: unknown stamps never prove that a file stayed still. */
const referenceStampsMatch = (before: WatchedFileStamp, after: WatchedFileStamp): boolean => {
  if (before.kind === 'unreadable' || after.kind === 'unreadable') return false;
  if (before.kind === 'absent') return after.kind === 'absent';
  if (after.kind === 'absent') return false;
  return before.mtimeMs === after.mtimeMs && before.size === after.size;
};

test('generated stale stamps reconcile like the independent identity reference', () => {
  fc.assert(
    fc.property(stampPairListArbitrary, (pairs) => {
      const baseline = new Map<string, WatchedFileStamp>();
      const current = new Map<string, WatchedFileStamp>();
      pairs.forEach(([before, after], index) => {
        const filePath = `/virtual/config-${index}.json5`;
        baseline.set(filePath, before);
        current.set(filePath, after);
      });
      const stat: StatFile = (filePath) => {
        const stamp = current.get(filePath);
        if (stamp === undefined) throw new Error('The reference path was not generated.');
        if (stamp.kind === 'present') return {mtimeMs: stamp.mtimeMs, size: stamp.size};
        throw Object.assign(new Error('generated stamp state'), {code: stamp.kind === 'absent' ? 'ENOENT' : 'EACCES'});
      };
      const referenceChanged = pairs.some(([before, after]) => !referenceStampsMatch(before, after));

      expect(createWatchedFileReconciler(baseline, stat)()).toBe(referenceChanged);
    }),
    {numRuns: 100, seed: 399_363}
  );
});

type ReloadStep = Readonly<{kind: 'valid'; fontSize: number} | {kind: 'invalid'} | {kind: 'oversized'}>;
type ActiveFontSize = Readonly<{fontSize: number; basis: 'defaults' | 'last-known-good'}>;

const validConfigText = (fontSize: number): string =>
  `{config: {fontSize: ${fontSize}}, plugins: [], localPlugins: []}`;
const defaultsText = `{
  config: {fontSize: 12, defaultProfile: 'default', profiles: [{name: 'default', config: {}}]},
  plugins: [],
  localPlugins: []
}`;

const randomReloadStepArbitrary: fc.Arbitrary<ReloadStep> = fc.oneof(
  fc.integer({min: 13, max: 100}).map((fontSize): ReloadStep => ({kind: 'valid', fontSize})),
  fc.constant<ReloadStep>({kind: 'invalid'}),
  fc.constant<ReloadStep>({kind: 'oversized'})
);

const reloadSequenceArbitrary = fc
  .record({
    initialFontSize: fc.integer({min: 13, max: 100}),
    nextFontSize: fc.integer({min: 13, max: 100}),
    generated: fc.array(randomReloadStepArbitrary, {maxLength: 3})
  })
  .map(({initialFontSize, nextFontSize, generated}) => ({
    initialFontSize,
    steps: [
      {kind: 'valid', fontSize: nextFontSize} as const,
      {kind: 'oversized'} as const,
      {kind: 'invalid'} as const,
      {kind: 'oversized'} as const,
      ...generated,
      {kind: 'oversized'} as const
    ]
  }));

test('generated oversized reload sequences preserve the independent active-config model', async () => {
  await fc.assert(
    fc.asyncProperty(reloadSequenceArbitrary, async ({initialFontSize, steps}) => {
      const harness = await createConfigImportHarness();
      try {
        fs.writeFileSync(harness.mockPaths.defaultCfg, defaultsText, 'utf8');
        fs.writeFileSync(harness.mockPaths.defaultPlatformKeyPath(), '{}', 'utf8');
        fs.writeFileSync(harness.mockPaths.schemaPath, '{}', 'utf8');
        fs.writeFileSync(harness.mockPaths.cfgPath, validConfigText(initialFontSize), 'utf8');

        const started = harness._import('startup');
        let expected: ActiveFontSize = {fontSize: initialFontSize, basis: 'last-known-good'};
        expect(started.config.config.fontSize).toBe(expected.fontSize);

        for (const step of steps) {
          let sourceText: string;
          if (step.kind === 'valid') {
            sourceText = validConfigText(step.fontSize);
            expected = {fontSize: step.fontSize, basis: 'last-known-good'};
          } else if (step.kind === 'invalid') {
            sourceText = '{';
            expected = {fontSize: 12, basis: 'defaults'};
          } else {
            sourceText = `${validConfigText(101)}${' '.repeat(USER_FILE_MAX_BYTES.config + 1)}`;
          }

          fs.writeFileSync(harness.mockPaths.cfgPath, sourceText, 'utf8');
          const result = harness._import('reload');

          expect(result.config.config.fontSize).toBe(expected.fontSize);
          if (step.kind === 'oversized') {
            expect(result.report).toMatchObject({
              config: 'fallback',
              configCause: 'too-large',
              fallbackBasis: expected.basis
            });
            expect(fs.readFileSync(harness.mockPaths.cfgPath)).toEqual(Buffer.from(sourceText));
          }
        }
      } finally {
        harness.cleanup();
      }
    }),
    {numRuns: 12, seed: 399_364}
  );
});
