/** @file A deterministic writer runtime for suites that compose the writer. */
import type {ConfigWriterRuntime} from '../../app/config/config-writer-composition';

/**
 * Builds a writer runtime whose values a test can observe or replace.
 *
 * The revision counter starts at zero and advances once per recorded write, so
 * a test can assert the composed writer used this runtime rather than a
 * module-level singleton.
 *
 * @returns The runtime a composition function accepts.
 *
 * @example
 * ```ts
 * createConfiguredSettingsService({...deps, writerRuntime: createTestWriterRuntime()});
 * ```
 */
export const createTestWriterRuntime = (): ConfigWriterRuntime => {
  let revision = 0;
  return {
    sleep: async () => {
      await Promise.resolve();
    },
    platform: 'linux',
    processId: () => 42,
    newWriteToken: () => `${process.pid}-test`,
    revision: {
      nextRevision: () => {
        revision += 1;
        return revision;
      },
      currentRevision: () => revision,
      recordWrittenText: () => {
        // The writer suites own hash recording.
      }
    }
  };
};
