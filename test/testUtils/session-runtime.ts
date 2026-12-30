/** @file Drive real Session instances with deterministic PTYs and an injected clock. */
import type {SessionRuntimePorts} from '../../app/session';

const noop = () => {};
type Pty = ReturnType<SessionRuntimePorts['spawn']>;
type SpawnCall = Parameters<SessionRuntimePorts['spawn']>;

class FakePty implements Pty {
  readonly pid = 123;
  readonly cols = 80;
  readonly rows = 24;
  readonly process = 'fake-shell';
  handleFlowControl = false;
  kills = 0;
  private dataListener: (data: string) => void = noop;
  private exitListener: (event: {exitCode: number}) => void = noop;
  constructor(
    private readonly order: string[],
    private readonly initialData = ''
  ) {}
  onData(listener: (data: string) => void) {
    this.dataListener = listener;
    if (this.initialData) listener(this.initialData);
    return {dispose: noop};
  }
  onExit(listener: (event: {exitCode: number}) => void) {
    this.exitListener = listener;
    return {dispose: noop};
  }
  emitData(data: string) {
    this.dataListener(data);
  }
  emitExit(exitCode: number) {
    this.exitListener({exitCode});
  }
  kill() {
    this.kills++;
    this.order.push('kill');
  }
  resize() {}
  clear() {}
  write() {}
  pause() {}
  resume() {}
}

export const fixture = (replacementData = '') => {
  let now = 0;
  const order: string[] = [];
  const ptys: FakePty[] = [];
  const spawns: SpawnCall[] = [];
  const environments: Array<[string, string]> = [];
  const warnings: string[] = [];
  const ports: SessionRuntimePorts = {
    spawn(...args) {
      spawns.push(args);
      order.push('spawn');
      const pty = new FakePty(order, ptys.length > 0 ? replacementData : '');
      ptys.push(pty);
      return pty;
    },
    now: () => now,
    environment(profile, shell) {
      environments.push([profile, shell]);
      return {RESOLVED_SHELL: shell};
    },
    warn(message) {
      warnings.push(message);
      order.push('warn');
    },
    defaultShell: '/default-shell',
    useConpty: true
  };
  return {
    order,
    ptys,
    spawns,
    environments,
    warnings,
    ports,
    advance: (milliseconds: number) => {
      now += milliseconds;
    }
  };
};
