/** @file Seed one renderer error through Electron in a test-only process. */
import {app} from 'electron';
import {fileURLToPath} from 'node:url';
app.setAppPath(fileURLToPath(new URL('../../dist/app/', import.meta.url)));

app.once('browser-window-created', (_event, window) => {
  window.webContents.once('did-finish-load', async () => {
    try {
      await window.webContents.executeJavaScript(
        'console.warn("probe warning"); console.error("probe failure")\n//# sourceURL=console-probe.js'
      );
      // Let the window close handler tear down the PTY before Electron exits.
      app.quit();
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});

await import('../../dist/app/e2e-entry.mjs');
