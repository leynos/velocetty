/**
 * @file Declare the clipboard commands shared by privileged handlers and terminal clients.
 *
 * File arguments belong to a particular session. A non-empty reply carries
 * arguments or checked plain text. Null signals no content (including empty
 * text). The empty string signals refusal. Neither permits another read.
 */
import type {SessionId} from './common';

export type ClipboardIpcCommands = {
  'clipboard.readFileArguments': (uid: SessionId) => string | null;
  'clipboard.readFilePaths': () => string[];
  'clipboard.readText': () => string;
  'clipboard.writeText': (text: string) => void;
};
