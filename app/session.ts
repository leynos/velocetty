/** @file Owns the main-process lifecycle for one terminal PTY session.
 *
 * Session creates the PTY, batches its output, handles startup fallback shells,
 * and delivers exit after the final batch is flushed.
 */
import {recordLaunchOutcome} from './utils/launch-diagnostics';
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
import {createSessionEnvironment, type SessionKind} from './session-environment';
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
  environment(profile: string, shell: string, kind: SessionKind): NodeJS.ProcessEnv;
  warn(message: string): void;
  defaultShell: string;
  useConpty?: boolean;
};

const readSessionEnvironment = ({profile, shell, kind}: {profile: string; shell: string; kind: SessionKind}) =>
  createSessionEnvironment(
    profile,
    shell,
    {
      sourceEnv: process.env,
      readShellEnv: (resolvedShell) => shellEnv.sync(resolvedShell),
      readLocale: () => osLocale.sync(),
      readProfileEnv: (name) => config.getProfileConfig(name).env,
      decorateEnv: getDecoratedEnv,
      cliDirectory: path.dirname(cliScriptPath),
      defaultShell,
      productName,
      version
    },
    kind
  );

const sessionRuntime: SessionRuntimePorts = {
  spawn: (...args) => spawn(...args),
  now: () => Date.now(),
  environment: (profile, shell, kind) => readSessionEnvironment({profile, shell, kind}),
  warn: (message) => console.warn(message),
  defaultShell,
  useConpty
};

interface SessionOptions {
  uid: string;
  rows?: number;
  cols?: number;
  cwd?: string;
  shell?: string;
  shellArgs?: string[];
  kind?: SessionKind;
  profile: string;
}

const sessionCommand = (options: Pick<SessionOptions, 'shell' | 'shellArgs' | 'kind'>, defaultShell: string) => ({
  kind: options.kind ?? 'shell',
  shell: options.shell || defaultShell,
  shellArgs: options.shellArgs || ['--login']
});

type PtyExitOptions = Pick<SessionOptions, 'uid' | 'rows' | 'cols' | 'cwd' | 'profile' | 'kind'> & {
  shell: string;
  shellArgs: string[];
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

  init(session: SessionOptions) {
    const {uid, rows, cols, cwd, profile} = session;
    this.profile = profile;
    const {kind, shell, shellArgs} = sessionCommand(session, this.runtime.defaultShell);
    const options: IWindowsPtyForkOptions = {
      cols,
      rows,
      cwd,
      env: this.runtime.environment(profile, shell, kind)
    };

    // if config do not set the useConpty, it will be judged by the node-pty
    if (this.runtime.useConpty !== undefined) {
      options.useConpty = this.runtime.useConpty;
    }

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

    this.pty.onExit((event) => this.handlePtyExit(event, {uid, rows, cols, cwd, shell, shellArgs, kind, profile}));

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

    if (outcome.reason === 'ssh-failed') recordLaunchOutcome('ssh-exit-during-startup');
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
