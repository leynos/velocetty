/** @file Order plug-in initialization and CSS inspection before the first window. */

/** Side effects needed to expose and initialize plug-in views before opening a window. */
export type PluginCssStartupPorts = Readonly<{
  bindCreateWindow: (beforeOpen: () => void) => void;
  inspectEarlyWindow: () => void;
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
 * plug-ins retain their application API. An early factory call inspects the current
 * state. The normal window uses the post-`onApp` inspection.
 *
 * @param ports - Window and plug-in lifecycle callbacks supplied by the main process.
 *
 * @example
 * ```ts
 * initializePluginCssBeforeFirstWindow(ports); // onApp and inspection precede the first window
 * ```
 */
export function initializePluginCssBeforeFirstWindow(ports: PluginCssStartupPorts): void {
  let starting = true;
  ports.bindCreateWindow(() => {
    if (starting) ports.inspectEarlyWindow();
  });
  ports.registerWindowLifecycle();
  ports.onApp();
  ports.makeMenu();
  ports.subscribeToPluginChanges();
  ports.startCssInspection();
  starting = false;
  ports.subscribeToConfigChanges();
  ports.createInitialWindow();
}
