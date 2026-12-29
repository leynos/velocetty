/**
 * @file Open the browser fixture in a restricted Electron host.
 *
 * `build.ts` produces `target/browser-terminal-v1/index.html`, which this
 * sandboxed, context-isolated window loads with Node integration disabled. It
 * is the Electron counterpart to the browser run in `check.ts`.
 */
import {app, BrowserWindow} from 'electron';
import path from 'node:path';

app.once('ready', () => {
  const window = new BrowserWindow({
    width: 800,
    height: 600,
    useContentSize: true,
    webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false}
  });
  void window.loadFile(path.resolve('target/browser-terminal-v1/index.html'));
});
