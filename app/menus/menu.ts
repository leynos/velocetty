/** @file Builds the application menu, including its About and plugin dialogs. */
/*
 * The menu is assembled from the per-platform builders under `app/menus/menus/`
 * and from the decorated keymaps the configuration layer resolved. Every item
 * that runs a command calls the `CommandDispatcher` this module receives as a
 * parameter: the composition root, `app/start.ts`, builds that dispatcher over
 * the command table, so the menu cannot reach a handler by importing one. The
 * same module also builds and installs the menu through `buildMenu`, which the
 * composition root calls again on every configuration reload.
 */
// Packages
import {app, dialog, Menu, nativeImage} from 'electron';

// Utilities
import type {CommandDispatcher} from '../commands';
import {getConfig} from '../config';
import {icon} from '../config/paths';
import {getDecoratedKeymaps} from '../plugins';
import {
  getAggregatedInputSendToWriteLatencyMetrics,
  getAggregatedRendererRuntimeMetrics,
  getPtyBatchingThresholdMetrics,
  getRendererTypes,
  getRendererFallbackReasonCounts,
  getRendererWebGLContextCounts
} from '../utils/renderer-utils';
import {formatAboutDetail} from './about-detail';

import darwinMenu from './menus/darwin';
import editMenu from './menus/edit';
import helpMenu from './menus/help';
import shellMenu from './menus/shell';
import toolsMenu from './menus/tools';
import viewMenu from './menus/view';
import windowMenu from './menus/window';

const appName = app.name;
const appVersion = app.getVersion();

let menu_: Menu;
export const createMenu = (
  getLoadedPluginVersions: () => {name: string; version: string}[],
  execCommand: CommandDispatcher
) => {
  const config = getConfig();
  // We take only first shortcut in array for each command
  const allCommandKeys = getDecoratedKeymaps();
  const commandKeys: Record<string, string> = {};
  for (const command of Object.keys(allCommandKeys)) {
    commandKeys[command] = allCommandKeys[command][0];
  }

  let updateChannel = 'stable';

  if (config.updateChannel === 'canary') {
    updateChannel = 'canary';
  }

  const showAbout = () => {
    const loadedPlugins = getLoadedPluginVersions();
    const pluginList =
      loadedPlugins.length === 0 ? 'none' : loadedPlugins.map((plugin) => `\n  ${plugin.name} (${plugin.version})`);

    const rendererCounts: Record<string, number> = {};
    for (const type of Object.values(getRendererTypes())) {
      rendererCounts[type] = (rendererCounts[type] ?? 0) + 1;
    }
    const renderers = Object.entries(rendererCounts)
      .map(([type, count]) => type + (count > 1 ? ` (${count})` : ''))
      .join(', ');
    const fallbackReasonCounts = getRendererFallbackReasonCounts();
    const fallbackTotal = Object.values(fallbackReasonCounts).reduce((total, count) => total + count, 0);
    const fallbackReasons = Object.entries(fallbackReasonCounts)
      .map(([reason, count]) => reason + (count > 1 ? ` (${count})` : ''))
      .join(', ');
    const webGLContextCounts = getRendererWebGLContextCounts();
    const rendererRuntimeMetrics = getAggregatedRendererRuntimeMetrics();
    const inputSendToWriteLatency = getAggregatedInputSendToWriteLatencyMetrics();
    const batchingThresholdMetrics = getPtyBatchingThresholdMetrics();

    void dialog.showMessageBox({
      title: `About ${appName}`,
      message: `${appName} ${appVersion} (${updateChannel})`,
      detail: formatAboutDetail({
        renderers,
        webGLContextCounts,
        deferredWebGLRetries: rendererRuntimeMetrics.deferredWebGLRetries,
        fallbackTotal,
        fallbackReasons,
        rendererRuntimeMetrics,
        inputSendToWriteLatency,
        batchingThresholdMetrics,
        pluginList
      }),
      buttons: [],
      icon: nativeImage.createFromPath(icon)
    });
  };
  const menu = [
    ...(process.platform === 'darwin' ? [darwinMenu(commandKeys, execCommand, showAbout)] : []),
    shellMenu(
      commandKeys,
      execCommand,
      getConfig().profiles.map((p) => p.name)
    ),
    editMenu(commandKeys, execCommand),
    viewMenu(commandKeys, execCommand),
    toolsMenu(commandKeys, execCommand),
    windowMenu(commandKeys, execCommand),
    helpMenu(commandKeys, showAbout)
  ];

  return menu;
};

export const buildMenu = (template: Electron.MenuItemConstructorOptions[]): Electron.Menu => {
  menu_ = Menu.buildFromTemplate(template);
  return menu_;
};
