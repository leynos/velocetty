/** @file Verifies oversized user config is neither applied nor overwritten. */
import {expect, test} from 'bun:test';
import {readFileSync, writeFileSync} from 'node:fs';

import {USER_FILE_MAX_BYTES} from '@shared/config/bounded-file-policy';
import {createConfigImportHarness, sharedDefaultConfigFixture} from '../testUtils/config-import-harness';

const VALID_USER_CONFIG = `{config: {fontSize: 17}, plugins: [], localPlugins: []}`;

test('oversized start-up keeps safe defaults and the existing bytes', async () => {
  const harness = await createConfigImportHarness();
  try {
    writeFileSync(harness.mockPaths.defaultCfg, sharedDefaultConfigFixture);
    writeFileSync(harness.mockPaths.defaultPlatformKeyPath(), '{}');
    writeFileSync(harness.mockPaths.schemaPath, '{}');
    const oversized = ' '.repeat(USER_FILE_MAX_BYTES.config + 1);
    writeFileSync(harness.mockPaths.cfgPath, oversized);

    const result = harness._import('startup');

    expect(result.report.config).toBe('fallback');
    expect(result.report.configCause).toBe('too-large');
    expect(readFileSync(harness.mockPaths.cfgPath, 'utf8')).toBe(oversized);
    expect(result.writtenFiles.some((file) => file.kind === 'config')).toBe(false);
  } finally {
    harness.cleanup();
  }
});

test('oversized reload retains the accepted config and never acknowledges its bytes', async () => {
  const harness = await createConfigImportHarness();
  try {
    writeFileSync(harness.mockPaths.defaultCfg, sharedDefaultConfigFixture);
    writeFileSync(harness.mockPaths.defaultPlatformKeyPath(), '{}');
    writeFileSync(harness.mockPaths.schemaPath, '{}');
    writeFileSync(harness.mockPaths.cfgPath, VALID_USER_CONFIG);
    const accepted = harness._import('startup');

    const oversized = `${VALID_USER_CONFIG}${' '.repeat(USER_FILE_MAX_BYTES.config + 1)}`;
    writeFileSync(harness.mockPaths.cfgPath, oversized);
    const refused = harness._import('reload');

    expect(refused.report.configCause).toBe('too-large');
    expect(refused.config).toEqual(accepted.config);
    expect(refused.writtenFiles).toEqual([]);
    expect(readFileSync(harness.mockPaths.cfgPath, 'utf8')).toBe(oversized);
  } finally {
    harness.cleanup();
  }
});
