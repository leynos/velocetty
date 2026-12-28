/** @file Build CSS inspection ports from the live profile and plug-in sources. */
import type {PluginCssPorts, CssPlugin} from './plugin-css-advice';

type PluginCssConfigQueries = Pick<
  typeof import('./config'),
  'getDefaultProfile' | 'getDeprecatedCSS' | 'getProfileConfig' | 'getProfiles' | 'subscribe'
>;

/** Dependencies supplied by the configuration and plug-in composition root. */
export type PluginCssPortDependencies = Readonly<{
  config: PluginCssConfigQueries;
  getModules: () => readonly CssPlugin[];
  notify: PluginCssPorts['notify'];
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
  return {
    getConfigs: () => {
      const profiles = new Set([config.getDefaultProfile(), ...config.getProfiles().map(({name}) => name)]);
      return Array.from(profiles, (profile) => config.getProfileConfig(profile));
    },
    getModules,
    deprecatedClasses: config.getDeprecatedCSS,
    notify,
    onConfigChange: config.subscribe,
    onPluginChange
  } satisfies PluginCssPorts;
}
