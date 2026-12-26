/** @file Hot-reload detection and warning system for configuration changes.
 *
 * Handles CONFIG_RELOAD actions by comparing new config against current effective
 * config, classifying changes as live-reloadable or restart-required, and routing
 * them appropriately.
 *
 * - Live-reloadable changes: applied immediately
 * - Restart-required changes: queued with structured diagnostics for UI warning
 */

import type {
  configOptions,
  ConfigReloadClassification,
  ConfigReloadDiagnostic,
  ConfigReloadResult
} from '@shared/types/config';
import {getKeyScope, getReloadability} from './reloadability-registry';
import {getChangedKeys} from './layering';
import {isBoolean, isNumber, isString} from '../utils/runtime-guards';

type OptionalConfigKey = {
  [Key in keyof configOptions]-?: undefined extends configOptions[Key] ? Key : never;
}[keyof configOptions];

/** Live patches may clear optional config fields by setting them to `undefined`. */
export type LiveConfigPatch = {
  [Key in keyof configOptions]?: Key extends OptionalConfigKey ? configOptions[Key] | undefined : configOptions[Key];
};
type ReloadOperationResult = {success: boolean; error?: unknown};

/**
 * Merges live config changes into current config, treating undefined as deletion.
 *
 * Unlike deepMerge which skips undefined to preserve defaults, this function
 * deletes keys explicitly set to undefined (for key removals in live reload).
 *
 * @param currentConfig - The base configuration.
 * @param liveConfig - The live changes to apply (undefined values delete keys).
 * @returns A new configuration with live changes applied.
 */
const mergeLiveConfig = (currentConfig: configOptions, liveConfig: LiveConfigPatch): configOptions => {
  const result = {...currentConfig};

  // SAFETY: Live patches are constructed from keys of a resolved config object.
  for (const key of Object.keys(liveConfig) as Array<keyof configOptions>) {
    const value = liveConfig[key];
    if (value === undefined) {
      // SAFETY: LiveConfigPatch permits undefined only for optional config fields.
      delete result[key as OptionalConfigKey];
    } else {
      Object.assign(result, {[key]: value});
    }
  }

  return result;
};

/** Minimal logger interface for reload handler diagnostics. */
export type ReloadHandlerLogger = {
  /** Emit a warning-level log message. */
  readonly warn: (message: string, ...args: unknown[]) => void;
  /** Emit a debug-level log message. */
  readonly debug: (message: string, ...args: unknown[]) => void;
};

/** Dependencies required by the reload handler. */
export type ReloadHandlerDependencies = {
  /** Function to get the current effective configuration. */
  readonly getCurrentConfig: () => configOptions;
  /** Function to apply live configuration changes. */
  readonly applyLiveConfig: (config: LiveConfigPatch) => void;
  /** Function to emit restart-required warnings to the UI. */
  readonly emitRestartWarning: (diagnostics: ConfigReloadDiagnostic[]) => void;
  /** Optional logger for diagnostic output. Defaults to no-op. */
  readonly logger?: ReloadHandlerLogger;
};

/** Internal state tracking for the reload handler. */
export type ReloadHandlerState = {
  /** The last configuration that was successfully applied. */
  lastAppliedConfig: configOptions;
  /** Queue of pending restart-required changes. */
  pendingRestartChanges: ConfigReloadDiagnostic[];
  /** Whether there are unapplied changes requiring restart. */
  hasPendingRestartChanges: boolean;
};

/** Options for the reload detection process. */
export type ReloadDetectionOptions = {
  /** If true, automatically apply live-reloadable changes. */
  readonly autoApplyLive: boolean;
  /** If true, emit warnings for restart-required changes. */
  readonly emitWarnings: boolean;
};

const defaultDetectionOptions: ReloadDetectionOptions = {
  autoApplyLive: true,
  emitWarnings: true
};

const SENSITIVE_KEYS = ['env', 'plugins', 'bellSound'] as const;

const isReloadDebugEnabled = () => process.env['DEBUG_CONFIG_RELOAD'] === '1';

/** Returns true when the key is in the sensitive-keys list. */
const isSensitiveKey = (key?: string): key is (typeof SENSITIVE_KEYS)[number] =>
  key !== undefined && SENSITIVE_KEYS.some((sensitiveKey) => sensitiveKey === key);

/** Truncates a string to `maxLength` characters, appending `...` when cut. */
const truncateString = (value: string, maxLength: number): string =>
  value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;

/**
 * Formats a primitive (number or boolean) as a string.
 * Returns `null` for all other types.
 */
const formatPrimitive = (value: unknown): string | null => {
  if (isNumber(value) || isBoolean(value)) return String(value);
  return null;
};

/**
 * Truncates a value for safe display in diagnostic messages.
 * Prevents leaking secrets or flooding logs with large objects.
 *
 * @param value - The value to truncate.
 * @param key - The configuration key (used to redact sensitive values).
 * @param maxLength - Maximum length before truncation (default: 50).
 * @returns Truncated or redacted string representation.
 */
const truncateValue = (value: unknown, key?: string, maxLength = 50): string => {
  if (isSensitiveKey(key)) return '[redacted]';
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (isString(value)) return truncateString(value, maxLength);
  return formatPrimitive(value) ?? '[object]';
};

/**
 * Checks if a config key requires restart when changed.
 *
 * @param key - The configuration key to check.
 * @param scope - The scope of the config key.
 * @returns True if the setting requires restart, false if live-reloadable.
 */
const requiresRestart = (
  key: string,
  scope: 'root' | 'profile' | 'keymap' | 'plugin',
  logger?: ReloadHandlerLogger
): boolean => {
  const entry = getReloadability(key, scope);
  if (entry === undefined && isReloadDebugEnabled() && logger) {
    logger.debug(
      `[reload-handler] Unknown config key "${key}" (scope: ${scope}) - using default restart-required classification`
    );
  }
  return entry?.classification === 'restart' || entry === undefined;
};

/**
 * Checks if a config key can be live-reloaded.
 *
 * @param key - The configuration key to check.
 * @param scope - The scope of the config key.
 * @returns True if the setting is live-reloadable, false if restart is required.
 */
const isLiveReloadable = (
  key: string,
  scope: 'root' | 'profile' | 'keymap' | 'plugin',
  logger?: ReloadHandlerLogger
): boolean => {
  const entry = getReloadability(key, scope);
  if (entry === undefined && isReloadDebugEnabled() && logger) {
    logger.debug(
      `[reload-handler] Unknown config key "${key}" (scope: ${scope}) - using default restart-required classification`
    );
  }
  return entry?.classification === 'live';
};

/**
 * Classifies a configuration change as live-reloadable or restart-required.
 *
 * @param key - The configuration key that changed.
 * @param oldValue - The previous value.
 * @param newValue - The new value.
 * @returns A reload diagnostic with classification.
 */
export const classifyConfigChange = (key: string, oldValue: unknown, newValue: unknown): ConfigReloadDiagnostic => {
  const scope = getKeyScope(key);
  const entry = getReloadability(key, scope);

  if (!entry) {
    // Unknown key - default to restart-required for safety
    return {
      path: key,
      message: `Unknown configuration key "${key}" changed. Change will require restart to ensure safe application.`,
      classification: 'restart',
      rationale: 'Unknown keys default to restart-required for safety.'
    };
  }

  const classification = entry.classification;
  const isSensitive = isSensitiveKey(key);
  const changeDescription = isSensitive
    ? `${key}: ${truncateValue(oldValue, key)}`
    : `${key}: ${truncateValue(oldValue, key)} \u2192 ${truncateValue(newValue, key)}`;

  return classification === 'live'
    ? {
        path: key,
        message: `Configuration change applied live: ${changeDescription}`,
        classification: 'live',
        rationale: entry.rationale
      }
    : {
        path: key,
        message: `Configuration change requires restart: ${changeDescription}. ${entry.rationale}`,
        classification: 'restart',
        rationale: entry.rationale
      };
};

/**
 * Detects changes between old and new configuration objects.
 *
 * @param oldConfig - The previous configuration state.
 * @param newConfig - The new configuration state.
 * @returns Array of reload diagnostics for all changed keys.
 */
export const detectConfigChanges = (oldConfig: configOptions, newConfig: configOptions): ConfigReloadDiagnostic[] => {
  const changedKeys = getChangedKeys(oldConfig, newConfig);

  return changedKeys.map((key) => classifyConfigChange(String(key), oldConfig[key], newConfig[key]));
};

/**
 * Partitions changes into live-reloadable and restart-required categories.
 *
 * @param diagnostics - Array of reload diagnostics.
 * @returns Partitioned changes.
 */
export const partitionChanges = (diagnostics: ConfigReloadDiagnostic[]) => {
  const liveChanges: ConfigReloadDiagnostic[] = [];
  const restartChanges: ConfigReloadDiagnostic[] = [];

  for (const diagnostic of diagnostics) {
    if (diagnostic.classification === 'live') {
      liveChanges.push(diagnostic);
    } else {
      restartChanges.push(diagnostic);
    }
  }

  return {liveChanges, restartChanges};
};

/**
 * Extracts the live-reloadable subset of configuration changes.
 *
 * The _oldConfig parameter is intentionally unused/reserved for future API symmetry.
 *
 * @param _oldConfig - The previous configuration (unused).
 * @param newConfig - The new configuration.
 * @param liveDiagnostics - Diagnostics for live-reloadable changes.
 * @returns Partial config with only live-reloadable changes.
 */
export const extractLiveConfigChanges = (
  oldConfig: configOptions,
  newConfig: configOptions,
  liveDiagnostics: ConfigReloadDiagnostic[]
): LiveConfigPatch => {
  const result: LiveConfigPatch = {};

  // Iterate live diagnostics and extract values from newConfig
  // Including undefined values to properly handle key removals
  for (const {path: key} of liveDiagnostics) {
    if (hasConfigKey(oldConfig, key) || hasConfigKey(newConfig, key)) {
      Object.assign(result, {[key]: newConfig[key]});
    }
  }

  return result;
};

const hasConfigKey = (config: configOptions, key: string): key is keyof configOptions => Object.hasOwn(config, key);

/**
 * Creates a reload handler with the given dependencies.
 *
 * @param dependencies - The dependencies required by the handler.
 * @returns Reload handler functions and state accessors.
 */
export const createReloadHandler = (dependencies: ReloadHandlerDependencies) => {
  const {getCurrentConfig, applyLiveConfig, emitRestartWarning, logger} = dependencies;
  const log: ReloadHandlerLogger = logger ?? {
    warn: () => {},
    debug: () => {}
  };

  // Initialize state with current config
  let state: ReloadHandlerState = {
    lastAppliedConfig: getCurrentConfig(),
    pendingRestartChanges: [],
    hasPendingRestartChanges: false
  };

  const applyLiveChangesIfEnabled = (
    currentConfig: configOptions,
    newConfig: configOptions,
    liveChanges: ConfigReloadDiagnostic[],
    autoApplyLive: boolean
  ): ReloadOperationResult => {
    if (!autoApplyLive || liveChanges.length === 0) return {success: true};
    const liveConfig = extractLiveConfigChanges(currentConfig, newConfig, liveChanges);
    try {
      applyLiveConfig(liveConfig);
      log.warn('[reload-handler] Applied live-reloadable config changes:', {
        keys: liveChanges.map((d) => d.path)
      });
      state = {
        ...state,
        lastAppliedConfig: mergeLiveConfig(currentConfig, liveConfig)
      };
      return {success: true};
    } catch (error) {
      log.warn('[reload-handler] Failed to apply live config changes:', error);
      return {success: false, error: error};
    }
  };

  const updatePendingRestartState = (
    restartChanges: ConfigReloadDiagnostic[],
    emitWarnings: boolean
  ): ReloadOperationResult => {
    if (restartChanges.length === 0) return {success: true};
    const pendingMap = new Map<string, ConfigReloadDiagnostic>();
    for (const change of restartChanges) {
      pendingMap.set(change.path, change);
    }
    if (emitWarnings) {
      try {
        emitRestartWarning(restartChanges);
      } catch (error) {
        log.warn('[reload-handler] Failed to emit restart warning:', error);
        return {success: false, error: error};
      }
    }
    state = {
      ...state,
      pendingRestartChanges: [...pendingMap.values()],
      hasPendingRestartChanges: pendingMap.size > 0
    };
    log.warn('[reload-handler] Queued restart-required config changes:', {
      keys: restartChanges.map((d) => d.path),
      pendingCount: pendingMap.size
    });
    return {success: true};
  };

  /**
   * Processes a configuration reload, classifying and routing changes.
   *
   * @param newConfig - The new configuration to apply.
   * @param options - Options for the reload detection.
   * @returns The reload result with applied and pending changes.
   */
  const processReload = (
    newConfig: configOptions,
    options: Partial<ReloadDetectionOptions> = {}
  ): ConfigReloadResult => {
    const opts = {...defaultDetectionOptions, ...options};
    const currentConfig = state.lastAppliedConfig;

    const allChanges = detectConfigChanges(currentConfig, newConfig);
    const {liveChanges, restartChanges} = partitionChanges(allChanges);

    const liveResult = applyLiveChangesIfEnabled(currentConfig, newConfig, liveChanges, opts.autoApplyLive);
    const restartResult = updatePendingRestartState(restartChanges, opts.emitWarnings);

    const success = liveResult.success && restartResult.success;
    const errors: unknown[] = [];
    if (liveResult.error) errors.push(liveResult.error);
    if (restartResult.error) errors.push(restartResult.error);

    const result: ConfigReloadResult = {
      success,
      config: state.lastAppliedConfig,
      appliedLive: opts.autoApplyLive && liveResult.success ? liveChanges.map((d) => d.path) : [],
      restartRequired: restartResult.success ? restartChanges : []
    };
    if (errors.length > 0) result.errors = errors;
    return result;
  };

  /**
   * Clears all pending restart-required changes.
   *
   * Called after application restart when all pending changes have been applied.
   */
  const clearPendingChanges = () => {
    state = {
      ...state,
      lastAppliedConfig: structuredClone(getCurrentConfig()),
      pendingRestartChanges: [],
      hasPendingRestartChanges: false
    };
  };

  /**
   * Gets the current handler state.
   *
   * @returns The current reload handler state.
   */
  const getState = (): Readonly<ReloadHandlerState> => ({
    ...state,
    lastAppliedConfig: structuredClone(state.lastAppliedConfig),
    pendingRestartChanges: state.pendingRestartChanges.map((d) => ({...d}))
  });

  /**
   * Checks if there are pending restart-required changes.
   *
   * @returns True if restart is required to apply pending changes.
   */
  const isRestartRequired = (): boolean => state.hasPendingRestartChanges;

  /**
   * Gets the list of pending restart-required diagnostics.
   *
   * @returns Array of pending restart-required diagnostics.
   */
  const getPendingRestartDiagnostics = (): ConfigReloadDiagnostic[] => state.pendingRestartChanges.map((d) => ({...d}));

  return {
    processReload,
    clearPendingChanges,
    getState,
    isRestartRequired,
    getPendingRestartDiagnostics
  };
};

/**
 * Creates a formatted restart warning message from diagnostics.
 *
 * @param diagnostics - Array of restart-required diagnostics.
 * @returns Formatted warning message for display.
 */
export const formatRestartWarning = (diagnostics: ConfigReloadDiagnostic[]): string => {
  if (diagnostics.length === 0) {
    return '';
  }

  const header = 'Configuration changes require restart:';
  const items = diagnostics.map((d) => `  • ${d.path}: ${d.rationale}`);

  return [header, ...items, '', 'Please restart the application to apply these changes.'].join('\n');
};

/**
 * Checks if a specific config key change would require restart.
 *
 * @param key - The configuration key to check.
 * @returns True if changing this key would require restart.
 */
export const keyRequiresRestart = (key: string): boolean => {
  const scope = getKeyScope(key);
  return requiresRestart(key, scope);
};

/**
 * Checks if a specific config key can be live-reloaded.
 *
 * @param key - The configuration key to check.
 * @returns True if changing this key can be applied live.
 */
export const keyIsLiveReloadable = (key: string): boolean => {
  const scope = getKeyScope(key);
  return isLiveReloadable(key, scope);
};

/**
 * Gets the reload classification for a config key.
 *
 * @param key - The configuration key.
 * @returns The classification or undefined if unknown.
 */
export const getKeyReloadClassification = (key: string): ConfigReloadClassification | undefined => {
  const scope = getKeyScope(key);
  const entry = getReloadability(key, scope);
  return entry?.classification;
};
