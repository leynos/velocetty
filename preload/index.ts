/** @file Production preload. Keep its exposed surface limited to user-facing capabilities. */
import {contextBridge} from 'electron';
import {createRendererBridge} from './bridge';

const bridge = createRendererBridge();
if (process.isMainFrame && process.sandboxed && process.contextIsolated) {
  contextBridge.exposeInMainWorld('velocetty', bridge);
}
