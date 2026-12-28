/** @file Track window ownership and remove closed windows from the application registry. */
import type {BrowserWindow} from 'electron';
export type WindowTrackingOptions<TWindow> = Readonly<{
  window: TWindow;
  windows: Set<TWindow>;
  url: string;
  loadURL: (url: string) => Promise<void>;
  onClose: (listener: () => void) => void;
  clean: () => void;
}>;

/** Registers a window and its close cleanup. Example: trackWindow({window, windows, url, ...ports}). */
export function trackWindow<TWindow>({window, windows, url, loadURL, onClose, clean}: WindowTrackingOptions<TWindow>) {
  windows.add(window);
  void loadURL(url);
  onClose(() => {
    clean();
    windows.delete(window);
  });
}

/** Example: trackBrowserWindow(window, registry, url) loads a registered renderer. */
export function trackBrowserWindow(window: BrowserWindow, windows: Set<BrowserWindow>, url: string) {
  trackWindow({
    window,
    windows,
    url,
    loadURL: (target) => window.loadURL(target),
    onClose: (listener) => window.on('close', listener),
    clean: () => window.clean()
  });
}
