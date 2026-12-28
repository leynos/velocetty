/**
 * @file Register one window's session RPC handlers and own the session registry.
 *
 * window.ts supplies the registry and the adapters from window-session-ports.ts.
 * The returned factory is shared by local sessions and the main-process SSH
 * launch adapter; both paths announce and clean up the same decorated session.
 * Session input follows the same registry.
 */
import type {SshLaunch} from '../utils/ssh-launch';
import type {MainEvents, ProfileId, RendererEvents, SessionId, sessionExtraOptions} from '@shared/types/common';
import {warnRenderer, type RendererWarning} from '../renderer-warning';
import type {configOptions} from '@shared/types/config';
import {createSessionInputHandler, type SessionInputPorts} from './session-input';
import {InvalidSessionExtraOptionsError, parseSessionExtraOptions} from './session-options';
import type {DropSession} from '../utils/foreground-shell';
import {asProfileId, asSessionId} from '../utils/shared-ids';
import {
  launchWorkingDirectory,
  preservedWorkingDirectory,
  type DirectoryPaths,
  type PreservedDirectoryPorts
} from '../utils/session-working-directory';

type SessionEvents = 'ensure session' | 'new' | 'exit' | 'resize' | 'data' | 'info renderer';
type SessionReplies = 'session add' | 'session exit' | 'add notification';
export type SessionRpc = {
  on<K extends SessionEvents>(event: K, handler: (value: MainEvents[K]) => void): void;
  emit<K extends SessionReplies>(event: K, value: RendererEvents[K]): void;
};

type WindowPty = DropSession & {
  profile: string;
  pty: {process: string; pid: number} | null;
  on(event: 'exit', handler: () => void): void;
  exit(): void;
  resize(size: {cols: number; rows: number}): void;
};

type SessionOptions = sessionExtraOptions & {
  kind?: 'ssh';
  shell?: string;
  shellArgs?: string[];
  uid: SessionId;
  profile: ProfileId;
};
export type SessionPorts<S extends WindowPty> = {
  nextId(): string;
  takeDirectory(path: string): boolean;
  restoreDirectory(path: string): void;
  hasProfile(name: string): boolean;
  profileConfig(profile: string): Pick<configOptions, 'workingDirectory' | 'shell' | 'shellArgs'>;
  decorate(options: SessionOptions): SessionOptions;
  create(options: SessionOptions): S;
  launchArgument(): string | undefined;
  homeDirectory: string;
  paths: DirectoryPaths;
  directories: PreservedDirectoryPorts;
  input: Omit<SessionInputPorts, 'sessions'>;
  rendererInfo(info: MainEvents['info renderer']): void;
  forgetRenderer(uid: string): void;
};

type WindowSessions<S extends WindowPty> = {
  warn?: RendererWarning;
  rpc: SessionRpc;
  sessions: Map<string, S>;
  outputRouter: {attach(uid: string, session: S): void};
  profileName: string;
  configuration: () => Pick<configOptions, 'preserveCWD'>;
  ports: SessionPorts<S>;
};

function requestedProfile<S extends WindowPty>(
  {profileName, ports, warn = warnRenderer}: WindowSessions<S>,
  options: sessionExtraOptions
) {
  const profile = asProfileId(options.profile || profileName);
  if (profile !== profileName && !ports.hasProfile(profile)) {
    warn('window:event', 'unknown-profile');
    throw new InvalidSessionExtraOptionsError('Unknown terminal profile');
  }
  return profile;
}

function sessionOptions<S extends WindowPty>(window: WindowSessions<S>, options: sessionExtraOptions): SessionOptions {
  const {sessions, configuration, ports} = window;
  const uid = asSessionId(ports.nextId());
  const profile = requestedProfile(window, options);
  const active = options.activeUid ? sessions.get(options.activeUid) : undefined;
  const cwd = preservedWorkingDirectory({preserveCWD: configuration().preserveCWD, active, profile}, ports.directories);
  const {workingDirectory, shell, shellArgs} = ports.profileConfig(profile);
  const fallback = launchWorkingDirectory(
    {
      argument: ports.launchArgument(),
      platform: ports.input.platform,
      homeDirectory: ports.homeDirectory,
      configuredDirectory: workingDirectory
    },
    ports.paths
  );
  return ports.decorate({
    cwd: cwd || fallback,
    splitDirection: undefined,
    shell,
    shellArgs: [...shellArgs],
    ...options,
    profile,
    uid
  });
}

function createSessionWithDirectoryGrant<S extends WindowPty>(
  ports: Pick<SessionPorts<S>, 'takeDirectory' | 'restoreDirectory' | 'create'>,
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

function requestedSession<S extends WindowPty>(window: WindowSessions<S>, request: sessionExtraOptions) {
  const {sessions} = window;
  // Correlation belongs to the renderer request, outside decorated PTY options.
  const {requestId, ...launch} = parseSessionExtraOptions(request);
  const decorated = sessionOptions(window, launch);
  const options = decorated;
  const {uid} = options;
  if (sessions.has(uid)) throw new InvalidSessionExtraOptionsError('Session identifier is already in use.');
  return {options, directory: launch.cwd, requestId};
}

function addSession<S extends WindowPty>(window: WindowSessions<S>, request: sessionExtraOptions) {
  const launch = requestedSession(window, request);
  const session = createSessionWithDirectoryGrant(
    window.ports,
    launch.options,
    launch.directory,
    window.warn ?? warnRenderer
  );
  announceSession(window, session, launch);
  return session;
}

function sessionDetails(options: SessionOptions, session: WindowPty) {
  return {
    rows: options.rows,
    cols: options.cols,
    uid: options.uid,
    splitDirection: options.splitDirection,
    shell: session.shell,
    pid: session.pty?.pid ?? null,
    activeUid: options.activeUid || undefined,
    profile: options.profile
  };
}

function announceSession<S extends WindowPty>(
  window: WindowSessions<S>,
  session: S,
  {options, requestId}: ReturnType<typeof requestedSession>
) {
  const {sessions, ports, rpc, outputRouter} = window;
  const {uid} = options;
  sessions.set(uid, session);
  outputRouter.attach(uid, session);
  const added = sessionDetails(options, session);
  rpc.emit('session add', requestId ? {...added, requestId} : added);
  session.on('exit', () => {
    rpc.emit('session exit', {uid});
    ports.forgetRenderer(uid);
    sessions.delete(uid);
  });
}

/** Read the latest configuration per request. Example: registerWindowSessions({...window, configuration: () => cfg}). */
export function registerWindowSessions<S extends WindowPty>(window: WindowSessions<S>) {
  const {rpc, sessions, ports} = window;
  function start(request: sessionExtraOptions) {
    try {
      addSession(window, request);
    } catch (error) {
      if (!(error instanceof InvalidSessionExtraOptionsError)) throw error;
      rpc.emit('add notification', {
        text: `Unable to create session: ${error.message}`,
        url: '',
        dismissable: true
      });
    }
  }
  rpc.on('new', start);
  // Registration is synchronous. Earlier requests already own a PTY even
  // while their session add replies are still in transit to this renderer.
  rpc.on('ensure session', () => {
    if (sessions.size === 0) start({});
  });
  rpc.on('exit', ({uid}) => sessions.get(uid)?.exit());
  rpc.on('resize', ({uid, cols, rows}) => sessions.get(uid)?.resize({cols, rows}));
  rpc.on('data', createSessionInputHandler({sessions, ...ports.input}));
  rpc.on('info renderer', ports.rendererInfo);
  return {
    startLocalSession: () => start({}),
    createOptions: () => requestedSession(window, {}).options,
    createSession: (options: SessionOptions & SshLaunch) => ports.create(options),
    attachSession: (session: S, options: SessionOptions & SshLaunch) =>
      announceSession(window, session, {options, directory: undefined, requestId: undefined})
  };
}
