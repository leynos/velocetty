/** @file Build CSS inspection ports from the live profile and plug-in sources. */
import type {CustomCssAdvisory} from './config/custom-css/hook-advice';
import {renderCustomCssAdvisory} from './config/custom-css-presentation';
import type {NotificationDetails} from './utils/notification-log';
import type {PluginCssPorts, CssPlugin} from './plugin-css-advice';

type PluginCssConfigQueries = Pick<
  typeof import('./config'),
  'getDefaultProfile' | 'getDeprecatedCSS' | 'getProfileConfig' | 'getProfiles' | 'subscribe'
>;

/** Dependencies supplied by the configuration and plug-in composition root. */
export type PluginCssPortDependencies = Readonly<{
  config: PluginCssConfigQueries;
  getModules: () => readonly CssPlugin[];
  notify: (title: string, body: string, details?: NotificationDetails) => void;
  onPluginChange: PluginCssPorts['onPluginChange'];
}>;

/**
 * Builds the live ports used for CSS inspection.
 *
 * Inspection starts from raw merged profiles so the plug-in decorators see the
 * same input shape they receive during runtime decoration. Palette completion
 * remains owned by `config.decorateProfileConfig`.
 *
 * @param dependencies - Live config queries, plug-in modules and notification ports.
 * @returns Ports that read current profiles and plug-ins on each inspection.
 *
 * @example
 * ```ts
 * const ports = createPluginCssPorts({config, getModules, notify, onPluginChange});
 * ports.getConfigs(); // current raw profile configurations
 * ```
 */
export function createPluginCssPorts({config, getModules, notify, onPluginChange}: PluginCssPortDependencies) {
  const getProfileNames = () => [
    ...new Set([config.getDefaultProfile(), ...config.getProfiles().map(({name}) => name)])
  ];
  return {
    getProfileNames,
    getConfigs: () => getProfileNames().map((profile) => config.getProfileConfig(profile)),
    getModules,
    deprecatedClasses: config.getDeprecatedCSS,
    ...pluginCssNotifications(notify),
    onConfigChange: config.subscribe,
    onPluginChange
  } satisfies PluginCssPorts;
}

/** Example: forward decorator exceptions with the main-process diagnostic category. */
export function pluginCssNotifications(notify: PluginCssPortDependencies['notify']) {
  return {
    warnPlugin(advisory: CustomCssAdvisory) {
      const {title, body} = renderCustomCssAdvisory(advisory);
      notify(title, body);
    },
    reportFailure(name: string, error: unknown) {
      notify('Plugin error!', `"${name}" has encountered an error. Check Developer Tools for details.`, {
        category: 'thrown',
        error,
        operation: 'plugin-decoration'
      });
    }
  };
}
