/**
 * @file Launch the #318 browser fixture with the pinned Electron runtime.
 * Load fixture.html and call globalThis.exercise() from the fixture.js bundle
 * to isolate browser API failures from Velocetty integration problems.
 */
import {app, BrowserWindow} from 'electron';
import {fileURLToPath} from 'node:url';

app.once('ready', async () => {
  const window = new BrowserWindow({webPreferences: {sandbox: true, contextIsolation: true}});
  try {
    await window.loadFile(fileURLToPath(new URL('fixture.html', import.meta.url)));
    const result = await window.webContents.executeJavaScript('globalThis.exercise()');
    if (result !== 'DOM WebGL') throw new Error('Fixture did not complete');
    console.log(result, process.versions.electron, process.versions.chrome);
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
