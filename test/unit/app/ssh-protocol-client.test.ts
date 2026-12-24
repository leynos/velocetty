/** @file Verifies unchanged development and production SSH/CLI startup behaviour through host ports. */
import {expect, test} from 'bun:test';
import {configureSshProtocolClient, type SshProtocolClientPorts} from '../../../app/utils/ssh-protocol-client';

function fixture(isDev: boolean, desired: boolean | undefined, initial: boolean) {
  let current = initial;
  const effects: string[] = [];
  const queries: string[] = [];
  const ports: SshProtocolClientPorts = {
    isDev,
    getDefaultSSHApp() {
      queries.push('config');
      return desired;
    },
    isDefaultProtocolClient(scheme) {
      queries.push(scheme);
      return current;
    },
    setAsDefaultProtocolClient(scheme) {
      effects.push(`set:${scheme}`);
      current = true;
      return true;
    },
    removeAsDefaultProtocolClient(scheme) {
      effects.push(`remove:${scheme}`);
      current = false;
      return true;
    },
    log(message) {
      effects.push(`log:${message}`);
    },
    installCLI(withNotification) {
      effects.push(`cli:${String(withNotification)}`);
    }
  };
  return {ports, effects, queries, isRegistered: () => current};
}

for (const desired of [false, true, undefined]) {
  for (const initial of [false, true]) {
    test(`development skips config, protocol and CLI for desired ${String(desired)} and current ${initial}`, () => {
      const f = fixture(true, desired, initial);
      configureSshProtocolClient(f.ports);
      expect(f.effects).toEqual([]);
      expect(f.queries).toEqual([]);
      expect(f.isRegistered()).toBe(initial);
    });
  }
}

const productionCases = [
  {
    desired: true,
    initial: false,
    effects: ['log:Setting Hyper as default client for ssh:// protocol', 'set:ssh', 'cli:false'],
    registered: true
  },
  {
    desired: false,
    initial: true,
    effects: ['log:Removing Hyper from default client for ssh:// protocol', 'remove:ssh', 'cli:false'],
    registered: false
  },
  {desired: true, initial: true, effects: ['cli:false'], registered: true},
  {desired: false, initial: false, effects: ['cli:false'], registered: false},
  {
    desired: undefined,
    initial: true,
    effects: ['log:Removing Hyper from default client for ssh:// protocol', 'remove:ssh', 'cli:false'],
    registered: false
  },
  {desired: undefined, initial: false, effects: ['cli:false'], registered: false}
];
for (const example of productionCases) {
  test(`production reconciles desired ${String(example.desired)} with current ${example.initial}`, () => {
    const f = fixture(false, example.desired, example.initial);
    configureSshProtocolClient(f.ports);
    expect(f.effects).toEqual(example.effects);
    expect(f.isRegistered()).toBe(example.registered);
    expect(f.queries).toContain('ssh');
  });
}

test('a declined registration still installs the CLI once without retrying', () => {
  const f = fixture(false, true, false);
  const schemes: string[] = [];
  configureSshProtocolClient({
    ...f.ports,
    setAsDefaultProtocolClient(scheme) {
      schemes.push(scheme);
      return false;
    }
  });
  expect(schemes).toEqual(['ssh']);
  expect(f.effects).toEqual(['log:Setting Hyper as default client for ssh:// protocol', 'cli:false']);
});

test('protocol adapter failures propagate and prevent the subsequent CLI side effect', () => {
  const f = fixture(false, true, false);
  const error = new Error('protocol registration failed');
  expect(() =>
    configureSshProtocolClient({
      ...f.ports,
      setAsDefaultProtocolClient() {
        throw error;
      }
    })
  ).toThrow(error);
  expect(f.effects).toEqual(['log:Setting Hyper as default client for ssh:// protocol']);
});

test('CLI adapter failures propagate through the same startup error boundary', () => {
  const f = fixture(false, true, true);
  const error = new Error('CLI failed');
  expect(() =>
    configureSshProtocolClient({
      ...f.ports,
      installCLI() {
        throw error;
      }
    })
  ).toThrow(error);
  expect(f.effects).toEqual([]);
});
