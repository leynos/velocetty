/**
 * @file Refresh CSS findings when plug-ins load or configuration changes.
 *
 * app/plugins.ts supplies the live module list and exposes the returned query
 * over IPC. Reading the snapshot never invokes decorators or delivers notices.
 */
import type {IpcCommands} from '@shared/types/common';
import type {configOptions} from '@shared/types/config';
import {createCustomCssAdvisoryReporter} from './config/custom-css/advisory-reporter';
import type {NotificationDetails} from './utils/notification-log';

export type CssPlugin = {
  _name?: string;
  decorateConfig?(config: configOptions): configOptions;
};

type Findings = ReturnType<IpcCommands['getDeprecatedConfig']>;
type Subscribe = (refresh: () => void) => void;
export type PluginCssPorts = Readonly<{
  getConfig(): configOptions;
  getModules(): readonly CssPlugin[];
  deprecatedClasses(config: configOptions): string[];
  notify(title: string, body: string, details?: NotificationDetails): void;
  onConfigChange: Subscribe;
  onPluginChange: Subscribe;
}>;

function inspectPlugins(
  ports: PluginCssPorts,
  report: ReturnType<typeof createCustomCssAdvisoryReporter>['reportPlugin']
) {
  const base = ports.getConfig();
  const findings = new Map<string, Findings[string]>();
  for (const plugin of ports.getModules()) {
    const name = plugin._name;
    if (!name || !plugin.decorateConfig) continue;
    try {
      // Each decorator gets the undecorated configuration, including those
      // that mutate their argument instead of returning a fresh object.
      const config = plugin.decorateConfig(structuredClone(base));
      const css = ports.deprecatedClasses(config);
      const retiredHooks = report(name, base.css, config.css);
      if (css.length > 0 || retiredHooks.length > 0) findings.set(name, {css, retiredHooks});
    } catch (error) {
      ports.notify('Plugin error!', `"${name}" has encountered an error. Check Developer Tools for details.`, {
        category: 'thrown',
        error,
        operation: 'plugin-decoration'
      });
    }
  }
  return findings;
}

/**
 * Start one advisory lifecycle. For example, two reads after start-up return
 * independent copies of the initial findings without repeating the warning.
 */
export function startPluginCssAdvice(ports: PluginCssPorts): IpcCommands['getDeprecatedConfig'] {
  const {reportPlugin, forgetPlugin} = createCustomCssAdvisoryReporter({notify: ports.notify});
  let snapshot: Findings = {};
  const refresh = () => {
    const next = inspectPlugins(ports, reportPlugin);
    // Clearing a finding, including by unloading the plug-in, rearms it.
    for (const name of Object.keys(snapshot)) {
      if (!next.has(name)) forgetPlugin(name);
    }
    snapshot = Object.fromEntries(next);
  };
  refresh();
  ports.onConfigChange(refresh);
  ports.onPluginChange(refresh);
  return () => structuredClone(snapshot);
}
