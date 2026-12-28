/** @file Augment Electron App and BrowserWindow with pendingOpens, sessions and rpc (Server from app/rpc.ts). */
import type {Server} from '../app/rpc';

declare global {
  namespace Electron {
    interface App {
      config: typeof import('../app/config');
      plugins: typeof import('../app/plugins');
      getWindows: () => Set<BrowserWindow>;
      getLastFocusedWindow: () => BrowserWindow | null;
      pendingOpens?: Array<(win: BrowserWindow) => void>;
      createWindow: (
        fn?: (win: BrowserWindow) => void,
        options?: {size?: [number, number]; position?: [number, number]},
        profileName?: string
      ) => BrowserWindow;
      setVersion: (version: string) => void;
    }

    // type Server = import('./rpc').Server;
    interface BrowserWindow {
      launchSsh: (launch: import('../app/utils/ssh-launch').SshLaunch) => void;
      pendingOpens?: Array<(win: BrowserWindow) => void>;
      uid: string;
      sessions: Map<any, any>;
      focusTime: number;
      clean: () => void;
      rpc: Server;
      profileName: string;
    }
  }
}
