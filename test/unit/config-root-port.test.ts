/**
 * @file The config root's single file-system port.
 *
 * `setup` receives the port the process root created, so the watcher's
 * self-write comparison and the start-up sweep both go through it. This case
 * drives both through an in-memory port and asserts the observable effects.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';

import {TEMPORARY_FILE_PREFIX} from '../../app/config/config-file-writer';
import {recordWrittenText, resetConfigWriteState} from '../../app/config/config-write-state';
import {createMemoryConfigFileSystem} from '../testUtils/config-file-port';
import {createWatchHarness, settle} from '../testUtils/config-watch-harness';

const CONFIG_TEXT = '{config: {fontSize: 16}}';

test.serial('setup sweeps and self-write-checks through the supplied port', async () => {
  const cfgDir = path.join('/tmp', 'velocetty-root-port');
  const cfgPath = path.join(cfgDir, 'config.json5');
  const stale = path.join(cfgDir, `${TEMPORARY_FILE_PREFIX}crashed-1.tmp`);
  const fileSystem = createMemoryConfigFileSystem();
  fileSystem.setFile(cfgPath, CONFIG_TEXT);
  fileSystem.setFile(stale, 'stale');
  recordWrittenText(CONFIG_TEXT);
  const harness = await createWatchHarness({configDir: cfgDir, fileSystem});

  try {
    harness.configModule.setup();

    // The start-up sweep removed the crashed write's sibling through the port.
    expect(fileSystem.files.has(stale)).toBe(false);

    harness.emit({event: 'change', eventPath: cfgPath});
    await settle();

    // The self-write comparison read the file through the same port.
    expect(fileSystem.reads).toContain(cfgPath);
  } finally {
    resetConfigWriteState();
  }
});
