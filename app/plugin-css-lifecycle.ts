/** @file Order plug-in initialization and CSS inspection before the first window. */
import type {PluginCssAdvice, PluginCssInspectionPorts, PluginCssPorts} from './plugin-css-advice';

type Trigger = 'startup' | 'window' | 'config' | 'plugin';
type Counts = {runs: number; decoratorFailures: number; retiredHooks: number};
export type InspectionRecord = Counts & {trigger: Trigger; durationMs: number};
type Instrumentation = Readonly<{now(): number; record(value: InspectionRecord): void}>;

/** Example: record cumulative advice outcomes while lifecycle owns subscriptions. */
export function createPluginCssLifecycle(advice: PluginCssAdvice, instrumentation?: Instrumentation) {
  const counts: Counts = {runs: 0, decoratorFailures: 0, retiredHooks: 0};
  let started = false;

  function inspect(ports: PluginCssInspectionPorts, trigger: Trigger = 'window') {
    const startedAt = instrumentation?.now() ?? 0;
    const result = advice.inspect(ports);
    counts.runs++;
    counts.decoratorFailures += result.decoratorFailures;
    counts.retiredHooks += result.retiredHooks;
    if (instrumentation) {
      instrumentation.record({...counts, trigger, durationMs: instrumentation.now() - startedAt});
    }
  }

  function start(ports: PluginCssPorts) {
    if (started) throw new Error('Plug-in CSS inspection already started');
    started = true;
    inspect(ports, 'startup');
    ports.onConfigChange(() => inspect(ports, 'config'));
    ports.onPluginChange(() => inspect(ports, 'plugin'));
  }

  return {inspect, read: advice.read, start};
}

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
