/** @file Order plug-in initialization and CSS inspection before the first window. */

/** Side effects needed to expose and initialize plug-in views before opening a window. */
export type PluginCssStartupPorts = Readonly<{
  bindCreateWindow: () => void;
  registerWindowLifecycle: () => void;
  onApp: () => void;
  makeMenu: () => void;
  subscribeToPluginChanges: () => void;
  startCssInspection: () => void;
  subscribeToConfigChanges: () => void;
  createInitialWindow: () => void;
}>;

/**
 * Initializes plug-in state and inspection before any initial window reads it.
 *
 * The window factory and platform lifecycle are registered first so `onApp`
 * plug-ins retain their application API. The first window is created only
 * after CSS inspection has observed the post-`onApp` plug-in state.
 *
 * @param ports - Window and plug-in lifecycle callbacks supplied by the main process.
 *
 * @example
 * ```ts
 * initializePluginCssBeforeFirstWindow(ports); // onApp and inspection precede the first window
 * ```
 */
export function initializePluginCssBeforeFirstWindow(ports: PluginCssStartupPorts): void {
  ports.bindCreateWindow();
  ports.registerWindowLifecycle();
  ports.onApp();
  ports.makeMenu();
  ports.subscribeToPluginChanges();
  ports.startCssInspection();
  ports.subscribeToConfigChanges();
  ports.createInitialWindow();
}
