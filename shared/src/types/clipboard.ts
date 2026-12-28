/**
 * @file Declare the clipboard commands shared by privileged handlers and terminal clients.
 *
 * File arguments belong to a particular session. Plain text comes from the same
 * snapshot. A null reply signals no data and an empty string suppresses a refused paste.
 */
import type {SessionId} from './common';

export type ClipboardIpcCommands = {
  'clipboard.readFileArguments': (uid: SessionId) => string | null;
  'clipboard.readFilePaths': () => string[];
  'clipboard.readText': () => string;
  'clipboard.writeText': (text: string) => void;
};
