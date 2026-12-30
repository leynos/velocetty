/**
 * @file Exercise the real Electron renderer error listener in a disposable window.
 * spawn-console-probe.ts selects a console error or an inline script blocked by
 * the loaded renderer policy. Both controls use the unchanged development entry.
 */
import {app} from 'electron';
import {fileURLToPath} from 'node:url';
app.setAppPath(fileURLToPath(new URL('../../dist/app/', import.meta.url)));

// Even if the policy regresses, the sentinel contains no executable statements.
const inlineProbe = `(() => {
  const sentinel = document.createElement('script');
  sentinel.textContent = '/* renderer CSP positive control */';
  document.head.append(sentinel);
  sentinel.remove();
})()`;
const consoleProbe = 'console.warn("probe warning"); console.error("probe\\nfailure")\n//# sourceURL=console-probe.js';
const probe = process.argv.includes('csp') ? inlineProbe : consoleProbe;

app.once('browser-window-created', (_event, window) => {
  window.webContents.once('did-finish-load', async () => {
    try {
      await window.webContents.executeJavaScript(probe);
      // Let the window close handler tear down the PTY before Electron exits.
      app.quit();
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});

await import('../../dist/app/e2e-entry.mjs');
