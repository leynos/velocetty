/**
 * @file The plugin runtime's write-once settings persistence.
 *
 * Responsibilities:
 * - Hold the ports `app/start.ts` supplies and run the persistence step once.
 * - Leave the step un-run, and retry on a later call, when the ports are not
 *   yet configured or the persistence attempt throws.
 * - Report both conditions as bounded lines, never a path or a raw message.
 *
 * Invariants:
 * - A configured, successful run is recorded, so later windows cannot write
 *   the same defaults again.
 * - A warning or a thrown failure never records the run, so the next caller
 *   retries after the cause is fixed.
 *
 * Usage:
 * - `app/plugins.ts` builds one with the real persistence step and
 *   `console.warn`, and exports `configurePluginRuntime` from it.
 *
 * Related modules:
 * - `./plugin-runtime.ts` owns the JSON5 write itself.
 * - `../start.ts` is the only production caller of `configurePluginRuntime`.
 */
import {describeError} from '../utils/error-code';

import type {ConfigWriterRuntime} from '../config/config-writer-composition';
import type {ConfigFileSystemPort} from '../config/config-file-writer';

/** The ports the plugin runtime persists through, supplied by `app/start.ts`. */
export type PluginRuntimeOptions = {
  /** The resolved config path, so the runtime writes the file the app watches. */
  readonly configFilePath: string;
  readonly fileSystem: ConfigFileSystemPort;
  readonly writerRuntime: ConfigWriterRuntime;
};

/** A bounded warning line, with structured details only where they are fixed tokens. */
export type PluginPersistenceWarn = (
  message: string,
  details?: Readonly<{category: 'thrown'; error: ReturnType<typeof describeError>; operation: 'plugin-settings'}>
) => void;

/** What the persistence unit calls and reports through. */
export type PluginSettingsPersistenceDependencies = {
  /** Runs the actual persistence for the supplied ports. */
  readonly persist: (options: PluginRuntimeOptions) => void;
  readonly warn: PluginPersistenceWarn;
};

/** The surface `app/plugins.ts` exposes to the root and its own callers. */
export type PluginSettingsPersistence = {
  configure: (options: PluginRuntimeOptions) => void;
  ensurePersisted: () => void;
};

/**
 * Builds the write-once persistence unit.
 *
 * @param dependencies - The persistence step and the bounded warning sink.
 * @returns The configure and ensure surface.
 *
 * @example
 * ```ts
 * const persistence = createPluginSettingsPersistence({persist, warn});
 * persistence.ensurePersisted(); // warns: not configured yet
 * ```
 */
export const createPluginSettingsPersistence = ({
  persist,
  warn
}: PluginSettingsPersistenceDependencies): PluginSettingsPersistence => {
  let options: PluginRuntimeOptions | undefined;
  let isPersisted = false;

  return {
    configure: (next) => {
      options = next;
    },
    ensurePersisted: () => {
      if (isPersisted) {
        return;
      }
      if (options === undefined) {
        warn('[runtime-plugins] Plugin runtime is not configured; settings defaults were not persisted.');
        return;
      }

      try {
        persist(options);
        isPersisted = true;
      } catch (error) {
        // The raw value may quote a settings path; the bounded description
        // still says which fixed category of failure occurred.
        warn('Failed to persist runtime plugin settings defaults.', {
          category: 'thrown',
          error: describeError(error),
          operation: 'plugin-settings'
        });
      }
    }
  };
};
