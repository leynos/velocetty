/** @file Track window ownership and remove closed windows from the application registry. */
type TrackedWindow = Readonly<{
  loadURL: (url: string) => Promise<void>;
  on: (event: 'close', listener: () => void) => void;
  clean: () => void;
}>;

/** Example: trackBrowserWindow(window, registry, url) loads a registered renderer. */
export function trackBrowserWindow<Window extends TrackedWindow>(window: Window, windows: Set<Window>, url: string) {
  windows.add(window);
  void window.loadURL(url);
  window.on('close', () => {
    window.clean();
    windows.delete(window);
  });
}
