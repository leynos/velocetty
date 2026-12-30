/**
 * @file The one construction of the settings service from the config root.
 *
 * `app/start.ts` owns the process wiring; this function is the part a test can
 * drive: it receives the defaults query, the file-system port, the metrics and
 * spans, and the path, and returns the service the IPC handlers expose.
 */
import {createConfigWriterDependencies, type ConfigWriterRuntime} from '../config/config-writer-composition';
import {createConfigDocumentReader} from './config-document-reader';
import {createSettingsService, type SettingsService} from './settings-service';
import {fileKindFor} from './settings-file-kind';

import type {ConfigMetrics} from '../config/config-metrics';
import type {ConfigSpanRecorder} from '../config/config-spans';
import type {ConfigFileSystemPort} from '../config/config-file-writer';
import type {JsonObject} from '@shared/types/json';

/** Everything the composition root supplies to the settings service. */
export type SettingsCompositionDependencies = {
  /** The resolved active config path. */
  readonly configPath: string;
  readonly fileSystem: ConfigFileSystemPort;
  /** The bundled defaults, read through the config root's query. */
  readonly getConfigDefaults: () => JsonObject;
  /** The raw user layer accepted by the importer, before defaults or profile overlays. */
  readonly getRetainedUserValues: () => JsonObject;
  readonly getDefaultProfileName: () => string;
  /** The process-wide counter tally. */
  readonly metrics: ConfigMetrics;
  /** The process-wide span recorder. */
  readonly spans: ConfigSpanRecorder;
  /** The one bounded line sink for settings writes. */
  readonly log: (line: string) => void;
  /** The process-supplied writer values, owned by `app/start.ts`. */
  readonly writerRuntime: ConfigWriterRuntime;
};

/**
 * Builds the settings service over the injected process state.
 *
 * @param dependencies - The path, ports, defaults query, and reporting sinks.
 * @returns The service the IPC handlers expose.
 *
 * @example
 * ```ts
 * const service = createConfiguredSettingsService({configPath, fileSystem, getConfigDefaults, getRetainedUserValues, getDefaultProfileName, metrics, spans, log, writerRuntime});
 * ```
 */
export const createConfiguredSettingsService = (dependencies: SettingsCompositionDependencies): SettingsService =>
  createSettingsService({
    filePath: dependencies.configPath,
    readDocument: createConfigDocumentReader({
      filePath: dependencies.configPath,
      fileKind: fileKindFor(dependencies.configPath),
      getRetainedUserValues: dependencies.getRetainedUserValues,
      fileSystem: dependencies.fileSystem
    }).read,
    writer: createConfigWriterDependencies({
      fileSystem: dependencies.fileSystem,
      log: dependencies.log,
      metrics: dependencies.metrics,
      runtime: dependencies.writerRuntime
    }),
    defaults: dependencies.getConfigDefaults(),
    getDefaultProfileName: dependencies.getDefaultProfileName,
    spans: dependencies.spans,
    metrics: dependencies.metrics,
    log: dependencies.log
  });
