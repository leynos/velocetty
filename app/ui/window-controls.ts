/** @file Translate native window events and renderer controls at the Electron boundary. */
import {BrowserWindow, type BrowserWindowConstructorOptions, Menu} from 'electron';
import isDev from 'electron-is-dev';
import type {configOptions} from '@shared/types/config';
import {commandListener, type CommandDispatcher} from '../commands';
import {icon} from '../config/paths';
import type createRPC from '../rpc';
import toElectronBackgroundColor from '../utils/to-electron-background-colour';
import contextMenuTemplate from './contextmenu';

/** Builds Electron options before plugin decoration. Example: createWindowOptions(cfg, {width: 800}). */
export function createWindowOptions(
  cfg: configOptions,
  options: BrowserWindowConstructorOptions
): BrowserWindowConstructorOptions {
  return {
    minWidth: 370,
    minHeight: 190,
    backgroundColor: toElectronBackgroundColor(cfg.backgroundColor || '#000'),
    titleBarStyle: 'hiddenInset',
    title: 'Hyper.app',
    // we want to go frameless on Windows and Linux
    frame: process.platform === 'darwin',
    transparent: process.platform === 'darwin',
    icon,
    show: Boolean(process.env.HYPER_DEBUG || process.env.HYPERTERM_DEBUG || isDev),
    acceptFirstMouse: true,
    webPreferences: {
      nodeIntegration: true,
      navigateOnDragDrop: true,
      contextIsolation: false
    },
    ...options
  };
}

/** Bind controls once per window. Example: bindWindowControls(window, rpc, dispatch). */
export function bindWindowControls(
  window: BrowserWindow,
  rpc: ReturnType<typeof createRPC>,
  execCommand: CommandDispatcher
) {
  rpc.on('unmaximize', () => {
    window.unmaximize();
  });
  rpc.on('maximize', () => {
    window.maximize();
  });
  rpc.on('minimize', () => {
    window.minimize();
  });
  rpc.on('open context menu', (selection) => {
    Menu.buildFromTemplate(contextMenuTemplate(selection, execCommand)).popup({window});
  });
  rpc.on('open hamburger menu', ({x, y}) => {
    Menu.getApplicationMenu()?.popup({x: Math.ceil(x), y: Math.ceil(y)});
  });
  // Dragging the title bar can restore a maximized Windows window without a button click.
  const onGeometryChange = () => rpc.emit('windowGeometry change', {isMaximized: window.isMaximized()});
  window.on('maximize', onGeometryChange);
  window.on('unmaximize', onGeometryChange);
  window.on('minimize', onGeometryChange);
  window.on('restore', onGeometryChange);

  window.on('move', () => {
    const position = window.getPosition();
    rpc.emit('move', {bounds: {x: position[0], y: position[1]}});
  });
  rpc.on('close', () => {
    window.close();
  });
  rpc.on(
    'command',
    commandListener(execCommand, () => BrowserWindow.getFocusedWindow())
  );
  // pass on the full screen events from the window to react
  rpc.win.on('enter-full-screen', () => {
    rpc.emit('enter full screen');
  });
  rpc.win.on('leave-full-screen', () => {
    rpc.emit('leave full screen');
  });
}

/** Include dock launches that have no initial focus event. Example: trackWindowFocus(window). */
export function trackWindowFocus(window: BrowserWindow) {
  const updateFocusTime = () => {
    window.focusTime = process.uptime();
  };
  window.on('focus', updateFocusTime);
  updateFocusTime();
}
