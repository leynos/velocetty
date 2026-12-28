/** @file Opt-in, one-shot Linux display measurements from the first mounted window. */
import {app, screen} from 'electron';

/** Example: observeFirstDisplay() logs only the selected backend, display scale, zoom and DPR. */
export function observeFirstDisplay() {
  app.once('browser-window-created', (_event, window) => {
    window.webContents.once('did-finish-load', () => {
      const selected = app.commandLine.getSwitchValue('ozone-platform');
      const backend = ['x11', 'wayland', 'headless'].includes(selected) ? selected : 'auto';
      const scale = screen.getDisplayMatching(window.getBounds()).scaleFactor;
      const zoom = window.webContents.getZoomFactor();
      // A page can navigate or close while the sample crosses process boundaries.
      void window.webContents.executeJavaScript('window.devicePixelRatio').then(
        (value: unknown) => {
          const dpr = Number.isFinite(value) ? value : null;
          console.log('[velocetty-display]', JSON.stringify({backend, scale, zoom, dpr}));
        },
        () => console.log('[velocetty-display] unavailable')
      );
    });
  });
}
