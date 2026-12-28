/**
 * @file Supply Electron, native PTY and process adapters to window-sessions.ts.
 *
 * Creating the ports in window.ts keeps native bindings out of the RPC handlers.
 * Consult plug-ins for every request so reloading configuration affects new panes.
 */
import {existsSync} from 'node:fs';
import path from 'node:path';
import {app, type WebContents} from 'electron';
import type {OpenPermissionStore} from '../open-permissions';
import {getWorkingDirectoryFromPID} from 'native-process-working-directory';
import {v4 as uuidv4} from 'uuid';

import type {SessionPorts} from './window-sessions';
import {getProfiles} from '../config';
import {homeDirectory} from '../config/paths';
import {decorateSessionOptions, decorateSessionClass} from '../plugins';
import Session from '../session';
import {clock} from '../utils/clock';
import {linuxForeground} from '../utils/linux-foreground';
import {asRendererUid} from '../utils/shared-ids';
import {recordInputSendToWriteLatency, setRendererType, unsetRendererType} from '../utils/renderer-utils';

/** Example: newWindow supplies windowSessionPorts(owner, permissions, runtime) with its RPC and output router. */
export function windowSessionPorts(
  owner: WebContents,
  permissions: OpenPermissionStore<WebContents>,
  runtime: Readonly<{argv: readonly string[]; platform: NodeJS.Platform}>
): SessionPorts<Session> {
  return {
    nextId: () => uuidv4(),
    takeDirectory: (path) => permissions.takeDirectory(owner, path),
    restoreDirectory: (path) => permissions.restoreDirectory(owner, path),
    hasProfile: (name) => getProfiles().some((profile) => profile.name === name),
    profileConfig: (profile) => app.plugins.getDecoratedConfig(profile),
    decorate: decorateSessionOptions,
    create: (options) => {
      const DecoratedSession = decorateSessionClass(Session);
      return new DecoratedSession(options);
    },
    launchArgument: () => runtime.argv[1],
    homeDirectory,
    paths: path,
    directories: {
      isAbsolute: path.isAbsolute,
      exists: existsSync,
      read: getWorkingDirectoryFromPID,
      reportReadError: (error) => console.error(error)
    },
    input: {
      platform: runtime.platform,
      foregroundExecutable: linuxForeground,
      report: (reason, shell) => console.warn('[Session] Refused dropped path', {reason, shell}),
      now: clock.now,
      record: (uid, elapsed) => recordInputSendToWriteLatency(asRendererUid(uid), elapsed)
    },
    rendererInfo: ({uid, type, reason, runtimeMetrics}) =>
      setRendererType(asRendererUid(uid), type, reason, runtimeMetrics),
    forgetRenderer: (uid) => unsetRendererType(asRendererUid(uid))
  };
}
