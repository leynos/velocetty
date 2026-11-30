/** @file The one request that brings an existing window to the settings tab. */
/** The renderer channel that opens settings on the window that receives it. */
export const SETTINGS_OPEN_REQUEST = 'settings open req';

/** The payload: this open must survive the window's first session. */
export type SettingsOpenRequest = {readonly keepThroughInitialSession: true};

/** The RPC surface this request is sent through. */
export type SettingsOpenRpc = {
  readonly emit: (event: typeof SETTINGS_OPEN_REQUEST, payload: SettingsOpenRequest) => void;
};

/**
 * Asks the window to show its settings tab.
 *
 * The flag keeps the tab on screen through the one `session add` a new window
 * receives after its first load; a later session still takes the surface back.
 *
 * @param rpc - The window's renderer RPC channel.
 *
 * @example
 * ```ts
 * requestSettingsSurface(created.rpc);
 * ```
 */
export const requestSettingsSurface = (rpc: SettingsOpenRpc): void => {
  rpc.emit(SETTINGS_OPEN_REQUEST, {keepThroughInitialSession: true});
};
