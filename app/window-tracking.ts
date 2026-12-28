/** @file Track window ownership and remove closed windows from the application registry. */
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
