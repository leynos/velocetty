/**
 * @file The bundled defaults, as the settings service reports them.
 *
 * The import query wraps the defaults document; the settings tab only needs
 * its `config` object. This is the pure projection between them, so the shape
 * rule is testable without the import module or Electron.
 */
import {isJsonObject} from '../utils/runtime-guards';

import type {JsonObject} from '@shared/types/json';

/** The shape this projection needs from a defaults query result. */
export type DefaultsQuery = {
  readonly defaults: Readonly<{readonly config?: unknown}>;
};

/**
 * Projects a defaults query result onto its `config` object.
 *
 * @param query - The result of the import module's defaults query.
 * @returns The `config` object, or an empty object when it is not one.
 *
 * @example
 * ```ts
 * defaultsConfigOf({defaults: {config: {fontSize: 12}}}); // {fontSize: 12}
 * defaultsConfigOf({defaults: {config: 1}}); // {}
 * ```
 */
export const defaultsConfigOf = (query: DefaultsQuery): JsonObject =>
  isJsonObject(query.defaults.config) ? query.defaults.config : {};
