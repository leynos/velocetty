/** @file Consume one OS directory grant and return it only when PTY creation fails. */
import type {RendererWarning} from '../renderer-warning';
import {InvalidSessionExtraOptionsError} from './session-options';
import type {SessionOptions} from './window-session-options';

/** Example: a failed create(options) restores the approved directory for retry. */
export function createSessionWithDirectoryGrant<S>(
  ports: {
    takeDirectory(path: string): boolean;
    restoreDirectory(path: string): void;
    create(options: SessionOptions): S;
  },
  options: SessionOptions,
  directory: string | undefined,
  warn: RendererWarning
) {
  if (directory !== undefined && !ports.takeDirectory(directory)) {
    warn('window:event', 'directory-not-granted');
    throw new InvalidSessionExtraOptionsError('Directory was not opened by this window');
  }
  try {
    return ports.create(options);
  } catch (error) {
    // A failed PTY factory must not burn a one-shot directory launch grant.
    if (directory !== undefined) {
      ports.restoreDirectory(directory);
      warn('window:event', 'pty-creation-failed');
    }
    throw error;
  }
}
