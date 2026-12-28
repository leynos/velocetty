/** @file Order plug-in initialization and CSS inspection before the first window. */

/** Side effects needed to expose and initialize plug-in views before opening a window. */
export type PluginCssStartupPorts = Readonly<{
  bindInspectingWindowFactory: () => void;
  bindWindowFactory: () => void;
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
  ports.bindInspectingWindowFactory();
  ports.registerWindowLifecycle();
  ports.onApp();
  ports.makeMenu();
  ports.subscribeToPluginChanges();
  ports.startCssInspection();
  ports.bindWindowFactory();
  ports.subscribeToConfigChanges();
  ports.createInitialWindow();
}

/** Example: an onApp plug-in opening two windows inspects CSS before each call. */
export function inspectingWindowFactory<Args extends unknown[], Window>(
  inspect: () => void,
  open: (...args: Args) => Window
) {
  return (...args: Args) => {
    inspect();
    return open(...args);
  };
}
