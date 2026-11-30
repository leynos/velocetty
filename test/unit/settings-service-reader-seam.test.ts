/**
 * @file The settings service driven by a supplied read, with no file text.
 *
 * The service receives `FileRead` values from an adapter, so it must decide
 * snapshots and write refusals without a JSON5 document, a parser, or a file
 * port. These cases supply the read directly.
 */
import {expect, test} from 'bun:test';

import {createConfigWriterDependencies} from '../../app/config/config-writer-composition';
import {createSettingsService} from '../../app/settings/settings-service';
import {createMemoryConfigFileSystem} from '../testUtils/config-file-port';
import {createTestWriterRuntime} from '../testUtils/writer-runtime';

import type {FileRead} from '../../app/settings/file-state';
import type {configValidationDiagnostic} from '@shared/types/config';

const CONFIG_PATH = '/home/me/.config/Velocetty/config.json5';
const DIAGNOSTIC: configValidationDiagnostic = {
  path: '/config/scrollback',
  message: 'Expected `scrollback` to be a number.',
  suggestedFix: 'Set `scrollback` to a number.'
};

/** Builds the service over a supplied read and an empty memory port. */
const serviceWith = (readDocument: () => FileRead) =>
  createSettingsService({
    filePath: CONFIG_PATH,
    readDocument,
    writer: createConfigWriterDependencies({
      fileSystem: createMemoryConfigFileSystem(),
      log: () => {},
      runtime: createTestWriterRuntime()
    }),
    defaults: {fontSize: 12},
    getDefaultProfileName: () => 'default'
  });

test('the snapshot renders the supplied read without parsing text', () => {
  const service = serviceWith(() => ({kind: 'invalid', userValues: {fontSize: 14}, diagnostics: [DIAGNOSTIC]}));

  const snapshot = service.readSnapshot();

  expect(snapshot.fileStatus).toEqual({kind: 'invalid', diagnostics: [DIAGNOSTIC]});
  expect(snapshot.userValues).toEqual({fontSize: 14});
  expect(snapshot.defaultValues).toEqual({fontSize: 12});
});

test('a supplied unreadable state refuses a write before the writer runs', async () => {
  const service = serviceWith(() => ({kind: 'unreadable', diagnostics: [DIAGNOSTIC]}));

  const outcome = await service.setValue({scope: 'core', key: 'fontSize'}, 16);

  expect(outcome).toEqual({kind: 'failed', reason: 'user-config-unreadable'});
});

test("a sibling-prefixed diagnostic is not the key's own diagnostic", async () => {
  // The service allows an edit only on a key that carries a diagnostic. A
  // sibling such as `/config/fontSizeX` must not count as `fontSize`'s own, so
  // the edit stays refused; a prefix-only match would have let it through to
  // the writer and answered `config-file-missing` instead.
  const sibling = {...DIAGNOSTIC, path: '/config/fontSizeX'};
  const service = serviceWith(() => ({kind: 'invalid', userValues: {fontSize: 14}, diagnostics: [sibling]}));

  const outcome = await service.setValue({scope: 'core', key: 'fontSize'}, 16);

  expect(outcome).toEqual({kind: 'failed', reason: 'user-config-invalid'});
});

test('a supplied legacy state refuses a reset as read-only', async () => {
  const service = serviceWith(() => ({kind: 'legacy', userValues: {}}));

  const outcome = await service.resetValue({scope: 'core', key: 'fontSize'});

  expect(outcome).toEqual({kind: 'failed', reason: 'legacy-json-config'});
});
