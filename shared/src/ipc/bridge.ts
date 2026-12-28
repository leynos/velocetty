/** @file Browser-safe contract for isolated renderer capabilities. */
import type {IpcCommands, MainEvents} from '../types/common';

export type Unsubscribe = () => void;
export type RendererBridge = {
  readonly commands: {
    [K in keyof IpcCommands]: (...args: Parameters<IpcCommands[K]>) => Promise<ReturnType<IpcCommands[K]>>;
  };
  readonly events: {[K in keyof MainEvents]: (payload?: unknown) => void};
  readonly platform: NodeJS.Platform;
  readonly debugOutput: boolean;
  readonly readBootstrap: () => {
    readonly name: string;
    readonly release: string;
    readonly config: unknown;
    readonly deprecated: unknown;
    readonly entries: readonly unknown[];
  } | null;
  readonly onReady: (fn: (uid: string, profile: string) => void) => Unsubscribe;
  readonly onMessage: (fn: (message: unknown) => void) => Unsubscribe;
  readonly onConfig: (fn: () => void) => Unsubscribe;
  readonly onPlugins: (fn: () => void) => Unsubscribe;
  readonly zoomWindows: () => void;
  readonly readBell: () => Promise<string | null>;
  readonly describeOpenFile: (path: string) => Promise<{directory: boolean; executable: boolean} | null>;
};
