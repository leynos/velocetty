/** @file Verifies oversized user config is neither applied nor overwritten. */
import * as fsExtra from 'fs-extra';
import {expect, test} from 'bun:test';
import {readFileSync, unlinkSync, writeFileSync} from 'node:fs';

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
    expect(result.report.fallbackBasis).toBe('defaults');
    expect(harness.getRetainedUserConfig()).toBeUndefined();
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
    const copy = harness.getRetainedUserConfig();
    expect(copy?.config?.fontSize).toBe(17);
    if (copy?.config) copy.config.fontSize = 42;

    const oversized = `${VALID_USER_CONFIG}${' '.repeat(USER_FILE_MAX_BYTES.config + 1)}`;
    writeFileSync(harness.mockPaths.cfgPath, oversized);
    const refused = harness._import('reload');

    expect(refused.report.configCause).toBe('too-large');
    expect(refused.report.fallbackBasis).toBe('last-known-good');
    expect(refused.config).toEqual(accepted.config);
    expect(harness.getRetainedUserConfig()?.config).toEqual({fontSize: 17});
    expect(refused.writtenFiles).toEqual([]);
    expect(readFileSync(harness.mockPaths.cfgPath, 'utf8')).toBe(oversized);
  } finally {
    harness.cleanup();
  }
});

test('oversized reload after a parse failure preserves the active defaults', async () => {
  const harness = await createConfigImportHarness();
  try {
    writeFileSync(harness.mockPaths.defaultCfg, sharedDefaultConfigFixture);
    writeFileSync(harness.mockPaths.defaultPlatformKeyPath(), '{}');
    writeFileSync(harness.mockPaths.schemaPath, '{}');
    writeFileSync(harness.mockPaths.cfgPath, VALID_USER_CONFIG);
    const accepted = harness._import('startup');

    writeFileSync(harness.mockPaths.cfgPath, '{ invalid json5');
    const parseFailure = harness._import('reload');
    expect(parseFailure.report).toMatchObject({config: 'fallback', configCause: 'parse', fallbackBasis: 'defaults'});
    expect(parseFailure.config).not.toEqual(accepted.config);

    const oversized = ' '.repeat(USER_FILE_MAX_BYTES.config + 1);
    writeFileSync(harness.mockPaths.cfgPath, oversized);
    const refused = harness._import('reload');

    expect(refused.report).toMatchObject({
      config: 'fallback',
      configCause: 'too-large',
      fallbackBasis: 'defaults'
    });
    expect(refused.config).toEqual(parseFailure.config);
    expect(readFileSync(harness.mockPaths.cfgPath, 'utf8')).toBe(oversized);
  } finally {
    harness.cleanup();
  }
});

test('a competing config created after the absence check survives bootstrap', async () => {
  let target = '';
  const winner = ' '.repeat(USER_FILE_MAX_BYTES.config + 1);
  const harness = await createConfigImportHarness({
    fs: {
      ...fsExtra,
      existsSync(file) {
        const exists = fsExtra.existsSync(file);
        if (file === target && !exists) writeFileSync(target, winner);
        return exists;
      }
    }
  });
  try {
    target = harness.mockPaths.cfgPath;
    writeFileSync(harness.mockPaths.defaultCfg, sharedDefaultConfigFixture);
    writeFileSync(harness.mockPaths.defaultPlatformKeyPath(), '{}');
    writeFileSync(harness.mockPaths.schemaPath, '{}');
    const result = harness._import('startup');
    expect(readFileSync(target).equals(Buffer.from(winner))).toBe(true);
    expect(result.writtenFiles.some((file) => file.kind === 'config')).toBe(false);
  } finally {
    harness.cleanup();
  }
});

test('the injected user-file reader controls startup bytes and reload failures', async () => {
  let reads = 0;
  const harness = await createConfigImportHarness({
    fs: {
      ...fsExtra,
      readSync(_descriptor: number, buffer: Buffer) {
        reads++;
        if (reads === 1) return buffer.write(VALID_USER_CONFIG);
        if (reads === 2) return 0;
        throw Object.assign(new Error('injected read failure'), {code: 'EIO'});
      }
    }
  });
  try {
    writeFileSync(harness.mockPaths.defaultCfg, sharedDefaultConfigFixture);
    writeFileSync(harness.mockPaths.defaultPlatformKeyPath(), '{}');
    writeFileSync(harness.mockPaths.schemaPath, '{}');
    writeFileSync(harness.mockPaths.cfgPath, '{config:{fontSize:42}}');

    harness._import('startup');
    expect(harness.getRetainedUserConfig()?.config).toEqual({fontSize: 17});
    expect(harness._import('reload').report).toMatchObject({config: 'fallback', configCause: 'read'});
    expect(reads).toBe(3);
  } finally {
    harness.cleanup();
  }
});

for (const source of ['config', 'keybindings'] as const) {
  test(`an oversized ${source} reload retains effective settings if the bundled files disappear`, async () => {
    const harness = await createConfigImportHarness();
    try {
      const paths = harness.mockPaths;
      writeFileSync(paths.defaultCfg, sharedDefaultConfigFixture.replace('config: {', 'config: {fontFamily: "Mono",'));
      writeFileSync(paths.defaultPlatformKeyPath(), '{"window:new":["ctrl+n"]}');
      writeFileSync(paths.schemaPath, '{}');
      writeFileSync(paths.cfgPath, VALID_USER_CONFIG);
      writeFileSync(paths.keybindingsPath, "{'window:close':'alt+w'}");
      const accepted = harness._import('startup').config;
      expect(accepted.config.fontFamily).toBe('Mono');
      expect(accepted.keymaps['window:new']).toEqual(['ctrl+n']);

      unlinkSync(paths.defaultCfg);
      unlinkSync(paths.defaultPlatformKeyPath());
      const target = source === 'config' ? paths.cfgPath : paths.keybindingsPath;
      writeFileSync(target, ' '.repeat(USER_FILE_MAX_BYTES[source] + 1));
      expect(harness._import('reload').config).toEqual(accepted);

      // A refusal must not freeze a valid edit to the other file.
      if (source === 'config') {
        writeFileSync(paths.keybindingsPath, "{'window:close':'ctrl+w'}");
        expect(harness._import('reload').config.keymaps).toEqual({...accepted.keymaps, 'window:close': ['ctrl+w']});
      } else {
        writeFileSync(paths.cfgPath, VALID_USER_CONFIG.replace('17', '19'));
        expect(harness._import('reload').config.config).toEqual({...accepted.config, fontSize: 19});
      }
    } finally {
      harness.cleanup();
    }
  });
}
