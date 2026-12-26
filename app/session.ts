/** @file Owns the main-process lifecycle for one terminal PTY session.
 *
 * Session creates the PTY, batches its output, handles startup fallback shells,
 * and delivers exit after the final batch is flushed.
 */
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import path from 'node:path';

import {app} from 'electron';
import defaultShell from 'default-shell';
import osLocale from 'os-locale';
import shellEnv from 'shell-env';
import type {IPty, IWindowsPtyForkOptions, spawn as npSpawn} from 'node-pty';

import * as config from './config';
import {cliScriptPath} from './config/paths';
import {productName, version} from './package.json';
import {getDecoratedEnv} from './plugins';
import DataBatcher from './session-data-batcher';
import {createSessionEnvironment} from './session-environment';
import {resolveSessionExit} from './session-exit';
import {formatSessionExitMessage} from './session-exit-message';

const createNodePtyError = () =>
  new Error(
    '`node-pty` failed to load. Typically this means that it was built incorrectly. Please check the `readme.md` to more info.'
  );

let spawn: typeof npSpawn;
try {
  spawn = createRequire(path.resolve(app.getAppPath(), 'session.js'))('node-pty').spawn;
} catch {
  throw createNodePtyError();
}

const useConpty = config.getConfig().useConpty;

export type SessionRuntimePorts = {
  spawn: typeof npSpawn;
  now(): number;
  environment(profile: string, shell: string): NodeJS.ProcessEnv;
  warn(message: string): void;
  defaultShell: string;
  useConpty?: boolean | undefined;
};

const readSessionEnvironment = ({profile, shell}: {profile: string; shell: string}) =>
  createSessionEnvironment(profile, shell, {
    sourceEnv: process.env,
    readShellEnv: (resolvedShell) => shellEnv.sync(resolvedShell),
    readLocale: () => osLocale.sync(),
    readProfileEnv: (name) => config.getProfileConfig(name).env,
    decorateEnv: getDecoratedEnv,
    cliDirectory: path.dirname(cliScriptPath),
    productName,
    version
  });

const sessionRuntime: SessionRuntimePorts = {
  spawn: (...args) => spawn(...args),
  now: () => Date.now(),
  environment: (profile, shell) => readSessionEnvironment({profile, shell}),
  warn: (message) => console.warn(message),
  defaultShell,
  useConpty
};

interface SessionOptions {
  uid: string;
  rows?: number | undefined;
  cols?: number | undefined;
  cwd?: string | undefined;
  shell?: string;
  shellArgs?: string[];
  profile: string;
}
type PtyExitOptions = Pick<SessionOptions, 'uid' | 'profile'> & {
  rows: number | undefined;
  cols: number | undefined;
  cwd: string | undefined;
  shell: string;
  shellArgs: string[];
};
type PtyLaunchOptions = Pick<SessionOptions, 'rows' | 'cols' | 'cwd' | 'profile'> & {shell: string};

const createPtyForkOptions = (
  runtime: SessionRuntimePorts,
  {cols, rows, cwd, profile, shell}: PtyLaunchOptions
): IWindowsPtyForkOptions => {
  const options: IWindowsPtyForkOptions = {env: runtime.environment(profile, shell)};
  if (cols !== undefined) options.cols = cols;
  if (rows !== undefined) options.rows = rows;
  if (cwd !== undefined) options.cwd = cwd;

  // node-pty chooses its own default when the configuration omits useConpty.
  if (runtime.useConpty !== undefined) options.useConpty = runtime.useConpty;
  return options;
};
// eslint-disable-next-line unicorn/prefer-event-target -- `decorateSessionClass` plugins receive the EventEmitter-compatible session API.
export default class Session extends EventEmitter {
  pty: IPty | null;
  batcher: DataBatcher | null;
  shell: string | null;
  ended: boolean;
  initTimestamp: number;
  profile!: string;
  constructor(
    options: SessionOptions,
    private readonly runtime: SessionRuntimePorts = sessionRuntime
  ) {
    super();
    this.pty = null;
    this.batcher = null;
    this.shell = null;
    this.ended = false;
    this.initTimestamp = this.runtime.now();
    this.init(options);
  }

  init({uid, rows, cols, cwd, shell: _shell, shellArgs: _shellArgs, profile}: SessionOptions) {
    this.profile = profile;
    const shell = _shell || this.runtime.defaultShell;
    const shellArgs = _shellArgs || ['--login'];
    const options = createPtyForkOptions(this.runtime, {cols, rows, cwd, profile, shell});

    try {
      this.pty = this.runtime.spawn(shell, shellArgs, options);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw /is not a function/.test(message) ? createNodePtyError() : error;
    }

    this.batcher = new DataBatcher(uid, (data) => this.emit('data', data));
    this.pty.onData((chunk) => {
      if (this.ended) {
        return;
      }
      this.batcher?.write(chunk);
    });

    this.pty.onExit((event) => this.handlePtyExit(event, {uid, rows, cols, cwd, shell, shellArgs, profile}));

    this.shell = shell;
    this.emit('pty ready');
  }

  private handlePtyExit(event: {exitCode: number}, options: PtyExitOptions) {
    if (this.ended) return;

    const outcome = resolveSessionExit(event.exitCode, this.runtime.now() - this.initTimestamp, options, {
      shell: this.runtime.defaultShell,
      shellArgs: ['--login']
    });
    if (outcome.kind === 'finished') {
      this.finishPtyOutput();
      return;
    }

    const message = formatSessionExitMessage(outcome, options);
    this.runtime.warn(message);
    this.batcher?.write(message.replaceAll('\n', '\r\n'));
    this.batcher?.flush();
    if (outcome.kind === 'fallback') {
      this.init({...options, shell: outcome.shell, shellArgs: outcome.shellArgs});
    }
  }

  private finishPtyOutput() {
    this.ended = true;
    this.batcher?.flush();
    this.emit('exit');
  }

  exit() {
    this.destroy();
  }

  write(data: string) {
    if (this.pty) {
      this.pty.write(data);
    } else {
      console.warn('Warning: Attempted to write to a session with no pty');
    }
  }

  resize({cols, rows}: {cols: number; rows: number}) {
    if (this.pty) {
      try {
        this.pty.resize(cols, rows);
      } catch (error) {
        console.error(error instanceof Error ? error.stack : error);
      }
    } else {
      console.warn('Warning: Attempted to resize a session with no pty');
    }
  }

  destroy() {
    if (this.ended) return;
    this.ended = true;
    this.batcher?.flush();
    if (this.pty) {
      try {
        this.pty.kill();
      } catch (error) {
        console.error('exit error', error instanceof Error ? error.stack : error);
      }
    } else {
      console.warn('Warning: Attempted to destroy a session with no pty');
    }
    this.emit('exit');
  }
}
