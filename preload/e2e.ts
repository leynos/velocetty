/** @file Test-only preload entry that adds shortcut attribution to the renderer bridge. */
import {contextBridge, ipcRenderer} from 'electron';
import {createPressRecorder} from './press';
import {createRendererBridge} from './bridge';

const probe = process.isMainFrame
  ? createPressRecorder(() => ipcRenderer.sendSync('velocetty-e2e-press-complete'))
  : undefined;
if (probe) {
  contextBridge.exposeInMainWorld('shortcutProbe', {begin: probe.begin, end: probe.end});
}

const bridge = createRendererBridge((event, data) => probe?.tag(event, data) ?? {});
if (process.isMainFrame && process.sandboxed && process.contextIsolated) {
  contextBridge.exposeInMainWorld('velocetty', bridge);
}
