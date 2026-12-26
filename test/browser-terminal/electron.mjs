/** @file Isolated Electron host for the same static page as the browser. */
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
