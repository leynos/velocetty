/**
 * @file Inspect plug-in CSS on startup and configuration or module changes.
 * Each profile starts from its own clone. Decorators run in load order and
 * contribute only newly introduced hooks. IPC and remote queries read copies
 * of the last completed inspection without running decorators or notifying.
 */
import type {IpcCommands} from '@shared/types/common';
import type {configOptions} from '@shared/types/config';
import {createCustomCssAdvisoryReporter} from './config/custom-css/advisory-reporter';
import {introducedHooks} from './config/custom-css/retired-style-hooks';
import {hookNames} from './config/custom-css/hook-advice';
import type {NotificationDetails} from './utils/notification-log';

export type CssPlugin = {
  _name?: string;
  decorateConfig?(config: configOptions): configOptions;
};

type Reader = IpcCommands['getDeprecatedConfig'];
type Findings = ReturnType<Reader>;
type Subscribe = (refresh: () => void) => void;
export type PluginCssPorts = Readonly<{
  getConfigs(): readonly configOptions[];
  getModules(): readonly CssPlugin[];
  deprecatedClasses(config: configOptions): string[];
  notify(title: string, body: string, details?: NotificationDetails): void;
  onConfigChange: Subscribe;
  onPluginChange: Subscribe;
}>;

type Inspection = {
  findings: Map<string, {css: Set<string>; hooks: Set<string>}>;
  failures: Map<string, unknown>;
};

function addFindings(result: Inspection, name: string, legacy: string[], hooks: string[]) {
  const found = result.findings.get(name) ?? {css: new Set<string>(), hooks: new Set<string>()};
  for (const css of legacy) found.css.add(css);
  for (const hook of hooks) found.hooks.add(hook);
  result.findings.set(name, found);
}

function inspectProfile(base: configOptions, modules: readonly CssPlugin[], ports: PluginCssPorts, result: Inspection) {
  let current = structuredClone(base);
  const inherited = new Set(hookNames(base.css));
  const baseLegacy = ports.deprecatedClasses(base);
  for (const plugin of modules) {
    const name = plugin._name;
    if (!name || !plugin.decorateConfig) continue;
    try {
      // Capture before calling a decorator that may mutate its argument.
      const before = current.css;
      const previousLegacy = ports.deprecatedClasses(current);
      const decorated = plugin.decorateConfig(current);
      const legacy = ports
        .deprecatedClasses(decorated)
        .filter((item) => !previousLegacy.includes(item) || baseLegacy.includes(item));
      const hooks = introducedHooks(before, decorated.css).filter((hook) => !inherited.has(hook));
      addFindings(result, name, legacy, hooks);
      current = decorated;
    } catch (error) {
      result.failures.set(name, error);
    }
  }
}

function inspectPlugins(ports: PluginCssPorts): Findings {
  const result: Inspection = {findings: new Map(), failures: new Map()};
  const modules = ports.getModules().filter((plugin) => plugin.decorateConfig);
  if (modules.length === 0) return {};
  for (const base of ports.getConfigs()) inspectProfile(base, modules, ports, result);
  for (const [name, error] of result.failures) {
    ports.notify('Plugin error!', `"${name}" has encountered an error. Check Developer Tools for details.`, {
      category: 'thrown',
      error,
      operation: 'plugin-decoration'
    });
  }
  const next = new Map<string, Findings[string]>();
  for (const [name, {css, hooks}] of result.findings) {
    if (css.size > 0 || hooks.size > 0) next.set(name, {css: [...css], retiredHooks: [...hooks].toSorted()});
  }
  return Object.fromEntries(next);
}

function deliverChanges(
  {reportPluginHooks, forgetPlugin}: ReturnType<typeof createCustomCssAdvisoryReporter>,
  notify: PluginCssPorts['notify'],
  previous: Findings | undefined,
  next: Findings
) {
  for (const [name, finding] of Object.entries(next)) {
    const warning = reportPluginHooks(name, finding.retiredHooks ?? []);
    if (warning) notify(`Plugin warning: ${name}`, warning);
  }
  // Unloading or clearing a finding rearms its warning.
  const removed = Object.keys(previous ?? {}).filter((name) => !Object.hasOwn(next, name));
  for (const name of removed) forgetPlugin(name);
}

/** Example: read() throws while pending, then returns a fresh snapshot after start(ports). */
export function createPluginCssAdvice() {
  let snapshot: Findings | undefined;
  function read(): Findings {
    if (!snapshot) throw new Error('Plug-in CSS inspection is pending');
    return structuredClone(snapshot);
  }
  const reporter = createCustomCssAdvisoryReporter();
  let started = false;
  function inspect(ports: PluginCssPorts) {
    const next = inspectPlugins(ports);
    deliverChanges(reporter, ports.notify, snapshot, next);
    snapshot = next;
  }
  function start(ports: PluginCssPorts) {
    if (started) throw new Error('Plug-in CSS inspection already started');
    started = true;
    const refresh = () => inspect(ports);
    refresh();
    ports.onConfigChange(refresh);
    ports.onPluginChange(refresh);
  }
  return {start, inspect, read};
}

/** Example: registerPluginCssReader(ipcMain, advice.read) exposes only the snapshot query. */
export function registerPluginCssReader(
  ipc: {handle(channel: 'getDeprecatedConfig', reader: Reader): void},
  read: Reader
) {
  ipc.handle('getDeprecatedConfig', read);
}
