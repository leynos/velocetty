/**
 * @file The one construction of the config writer's dependency groups.
 *
 * Both writers that persist settings — the settings service and the plugin
 * runtime — need the same ports, reporting sinks, and revision record. This
 * function is the only place that assembles them, and every process-supplied
 * value arrives as a parameter, so a test can replace the clock, the process
 * identity, the write token, and the revision state without a real file.
 */
import type {ConfigFileSystemPort, ConfigWriterDependencies, ConfigWriterRevision} from './config-file-writer';
import type {ConfigMetrics} from './config-metrics';

/** The process-supplied values a writer needs; the composition root chooses them. */
export type ConfigWriterRuntime = {
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly platform: NodeJS.Platform;
  readonly processId: () => number;
  /** A token unique among this process's in-flight writes. */
  readonly newWriteToken: () => string;
  readonly revision: ConfigWriterRevision;
};

/** Everything the composition root supplies to one writer's dependencies. */
export type ConfigWriterCompositionInput = {
  readonly fileSystem: ConfigFileSystemPort;
  readonly log: (message: string) => void;
  readonly metrics?: Pick<ConfigMetrics, 'increment'>;
  readonly runtime: ConfigWriterRuntime;
};

/**
 * Builds the writer's dependency groups from the root's values.
 *
 * @param input - The file port, the reporting sinks, and the runtime values.
 * @returns The dependency groups the writer takes.
 *
 * @example
 * ```ts
 * createConfigWriterDependencies({fileSystem, log, metrics, runtime});
 * ```
 */
export const createConfigWriterDependencies = ({
  fileSystem,
  log,
  metrics,
  runtime
}: ConfigWriterCompositionInput): ConfigWriterDependencies => ({
  ports: {
    fileSystem,
    sleep: runtime.sleep,
    platform: runtime.platform,
    processId: runtime.processId,
    newWriteToken: runtime.newWriteToken
  },
  reporting: metrics === undefined ? {log} : {log, metrics},
  revision: runtime.revision
});
