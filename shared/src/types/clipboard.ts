/**
 * @file Clipboard commands shared by the main process and typed renderer transport.
 * The session query exposes only the current permission for that pane.
 */
import type {SessionId} from './session-id';
import type {configOptions} from './config';

/** OSC 52 access levels the main process may disclose to a renderer. */
export type Osc52Mode = NonNullable<configOptions['osc52']>;

export type ClipboardIpcCommands = {
  'clipboard.readFilePaths': () => string[];
  'clipboard.readText': () => string;
  'clipboard.writeText': (text: string) => void;
  'clipboard.getSessionOsc52Mode': (uid: SessionId) => Osc52Mode;
};
