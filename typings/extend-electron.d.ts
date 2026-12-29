/**
 * @file Augment Electron's main-process App with config and plug-in types.
 * The app/rpc, app/config and app/plugins imports have no runtime effect.
 * app.plugins.deliverRendererConfig(profile) returns the delivered configuration.
 */
import type {Server} from '../app/rpc';

declare global {
  namespace Electron {
    interface App {
      config: typeof import('../app/config');
      plugins: typeof import('../app/plugins') & {
        deliverRendererConfig(profile: string): import('@shared/types/config').configOptions;
      };
      getWindows: () => Set<BrowserWindow>;
      getLastFocusedWindow: () => BrowserWindow | null;
      windowCallback?: (win: BrowserWindow) => void;
      createWindow: (
        fn?: (win: BrowserWindow) => void,
        options?: {size?: [number, number]; position?: [number, number]},
        profileName?: string
      ) => BrowserWindow;
      setVersion: (version: string) => void;
    }

    // type Server = import('./rpc').Server;
    interface BrowserWindow {
      uid: string;
      sessions: Map<any, any>;
      focusTime: number;
      clean: () => void;
      rpc: Server;
      profileName: string;
    }
  }
}
