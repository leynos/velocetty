/** @file Bind one window's PTY lifecycle and input events to its session registry. */
import {existsSync} from 'node:fs';
import path from 'node:path';
import {app} from 'electron';
import {getWorkingDirectoryFromPID} from 'native-process-working-directory';
import {v4 as uuidv4} from 'uuid';
import {z} from 'zod';

import type {sessionExtraOptions} from '@shared/types/common';
import type {configOptions} from '@shared/types/config';
import {createSessionInputHandler} from './session-input';
import {linuxForeground} from '../utils/linux-foreground';
import {asProfileId, asRendererUid, asSessionId} from '../utils/shared-ids';
import {homeDirectory} from '../config/paths';
import {decorateSessionOptions, decorateSessionClass} from '../plugins';
import type createRPC from '../rpc';
import Session from '../session';
import type {SessionOutputRouter} from '../session-output-router';
import {clock} from '../utils/clock';
import {recordInputSendToWriteLatency, setRendererType, unsetRendererType} from '../utils/renderer-utils';
import {
  launchWorkingDirectory as selectLaunchDirectory,
  preservedWorkingDirectory as selectPreservedDirectory
} from '../utils/session-working-directory';

class InvalidSessionExtraOptionsError extends Error {
  readonly code = 'INVALID_SESSION_EXTRA_OPTIONS';

  constructor(message: string) {
    super(message);
    this.name = 'InvalidSessionExtraOptionsError';
  }
}

const sessionExtraOptionsSchema: z.ZodType<sessionExtraOptions> = z
  .object({
    cwd: z.string().optional(),
    splitDirection: z.enum(['HORIZONTAL', 'VERTICAL']).optional(),
    activeUid: z.string().transform(asSessionId).nullable().optional(),
    isNewGroup: z.boolean().optional(),
    rows: z.number().optional(),
    cols: z.number().optional(),
    shell: z.string().optional(),
    shellArgs: z.array(z.string()).optional(),
    profile: z.string().transform(asProfileId).optional()
  })
  .strict();

const parseSessionExtraOptions = (payload: sessionExtraOptions = {}): sessionExtraOptions => {
  const parsed = sessionExtraOptionsSchema.safeParse(payload);
  if (parsed.success) return parsed.data;

  const [issue] = parsed.error.issues;
  if (issue.code === 'unrecognized_keys') {
    throw new InvalidSessionExtraOptionsError(`Session option "${issue.keys.join(', ')}" is not supported.`);
  }

  if (issue.path.length > 0) {
    throw new InvalidSessionExtraOptionsError(`Session option "${String(issue.path[0])}" is invalid: ${issue.message}`);
  }

  throw new InvalidSessionExtraOptionsError('Session options payload must be an object.');
};

/** Resolves the launch directory after platform argument normalization. Example: launchWorkingDirectory(cfg.workingDirectory). */
function launchWorkingDirectory(configuredDirectory: string | undefined): string {
  return selectLaunchDirectory(
    {argument: process.argv[1], platform: process.platform, configuredDirectory, homeDirectory},
    path
  );
}

/** Carries a matching pane's valid directory into a new session. Example: preservedWorkingDirectory(cfg, active, profile). */
function preservedWorkingDirectory(cfg: configOptions, active: Session | undefined, profile: string): string {
  return selectPreservedDirectory(
    {preserveCWD: cfg.preserveCWD, active, profile},
    {
      isAbsolute: path.isAbsolute,
      exists: existsSync,
      read: getWorkingDirectoryFromPID,
      reportReadError: (error) => console.error(error)
    }
  );
}

type WindowSessions = {
  rpc: ReturnType<typeof createRPC>;
  sessions: Map<string, Session>;
  outputRouter: SessionOutputRouter;
  profileName: string;
  configuration: () => configOptions;
};

/** Read the latest configuration per request. Example: registerWindowSessions({...ports, configuration: () => cfg}). */
export function registerWindowSessions({rpc, sessions, outputRouter, profileName, configuration}: WindowSessions) {
  function createSession(extraOptions: sessionExtraOptions = {}) {
    const uid = uuidv4();
    const extraOptionsFiltered = parseSessionExtraOptions(extraOptions);

    const profile = extraOptionsFiltered.profile || profileName;
    const activeSession = extraOptionsFiltered.activeUid ? sessions.get(extraOptionsFiltered.activeUid) : undefined;
    const cwd = preservedWorkingDirectory(configuration(), activeSession, profile);
    const profileCfg = app.plugins.getDecoratedConfig(profile);
    const workingDirectory = launchWorkingDirectory(profileCfg.workingDirectory);

    // remove the rows and cols, the wrong value of them will break layout when init create
    const defaultOptions = Object.assign(
      {
        cwd: cwd || workingDirectory,
        splitDirection: undefined,
        shell: profileCfg.shell,
        shellArgs: [...profileCfg.shellArgs]
      },
      extraOptionsFiltered,
      {
        profile: asProfileId(extraOptionsFiltered.profile || profileName),
        uid: asSessionId(uid)
      }
    );
    const options = decorateSessionOptions(defaultOptions);
    const DecoratedSession = decorateSessionClass(Session);
    const session = new DecoratedSession(options);
    sessions.set(uid, session);
    return {session, options};
  }

  rpc.on('new', (extraOptions) => {
    try {
      const {session, options} = createSession(extraOptions);

      sessions.set(options.uid, session);
      outputRouter.attach(options.uid, session);
      rpc.emit('session add', {
        rows: options.rows,
        cols: options.cols,
        uid: asSessionId(options.uid),
        splitDirection: options.splitDirection,
        shell: session.shell,
        pid: session.pty ? session.pty.pid : null,
        activeUid: options.activeUid ? asSessionId(options.activeUid) : undefined,
        profile: asProfileId(options.profile)
      });

      session.on('exit', () => {
        rpc.emit('session exit', {uid: asSessionId(options.uid)});
        unsetRendererType(asRendererUid(options.uid));
        sessions.delete(options.uid);
      });
    } catch (error) {
      if (error instanceof InvalidSessionExtraOptionsError) {
        rpc.emit('add notification', {
          text: `Unable to create session: ${error.message}`,
          url: '',
          dismissable: true
        });
        return;
      }

      throw error;
    }
  });

  rpc.on('exit', ({uid}) => {
    const session = sessions.get(uid);
    if (session) {
      session.exit();
    }
  });
  rpc.on('resize', ({uid, cols, rows}) => {
    const session = sessions.get(uid);
    if (session) {
      session.resize({cols, rows});
    }
  });
  rpc.on(
    'data',
    createSessionInputHandler({
      sessions,
      platform: process.platform,
      foregroundExecutable: linuxForeground,
      report: (reason, shell) => console.warn('[Session] Refused dropped path', {reason, shell}),
      now: clock.now,
      record: (uid, elapsed) => recordInputSendToWriteLatency(asRendererUid(uid), elapsed)
    })
  );
  rpc.on('info renderer', ({uid, type, reason, runtimeMetrics}) => {
    // Used in the "About" dialog
    setRendererType(asRendererUid(uid), type, reason, runtimeMetrics);
  });
}
