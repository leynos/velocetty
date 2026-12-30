/** @file Exercise the production scenario against an in-memory terminal and clock. */
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {expect, test} from 'bun:test';
import {z} from 'zod';
import type {ElectronApplication, Page} from 'playwright';
import {liveContexts} from '../replay/contexts';
import {verifyPair} from '../replay/filmstrip';
import {detectRenderer} from '../replay/filmstrip-queries';
import {artifactPathFor, createBuildIdentityReader, digestArtifact} from '../replay/filmstrip-build-identity';
import {
  filmstripLaunch,
  parseProbeArguments,
  runProbe,
  type RunProbePorts,
  type StartupFailure,
  type RuntimeCapabilities
} from '../replay/launch';
import {observePair} from '../replay/synchronized';
import {setupHappyDom} from '../testUtils/happy-dom';

function scenario(hashes = 'XBBACPBBAAABB') {
  const events: string[] = [];
  const writes: Array<string | number[]> = [];
  let index = 0;
  const ports = {
    restoreTab: async () => {
      events.push('hide', 'restore');
    },
    resize: async (cols: number) => {
      events.push(`resize ${cols}`);
    },
    settle: async (milliseconds: number) => {
      events.push(`settle ${milliseconds}`);
    },
    renderer: async () => {
      events.push('renderer');
      return 'dom' as const;
    },
    terminal: {
      write: async (data: string | number[]) => {
        writes.push(data);
      },
      now: () => 50,
      capture: async () => {
        const hash = hashes.at(index++);
        if (!hash) throw new Error('Unexpected extra frame');
        return {
          hash,
          text: hash === 'B' ? 'READY é B' : '',
          png: Buffer.from(hash),
          captureStartedAtMs: 100 + index,
          captureCompletedAtMs: 101 + index
        };
      }
    }
  };
  return {ports, events, writes};
}

function launchPorts(
  capabilities: RuntimeCapabilities,
  detectedRenderer: 'webgl' | 'canvas' | 'dom',
  location?: {appPath: string; packaged: boolean}
) {
  const events: string[] = [];
  const page = z
    .custom<Page>(() => true)
    .parse({
      evaluate: async () => {
        events.push('page:capabilities');
        return capabilities;
      },
      waitForTimeout: async (milliseconds: number) => {
        events.push(`page:wait:${milliseconds}`);
      }
    });
  const app = z
    .custom<ElectronApplication>(() => true)
    .parse({
      evaluate: async () => {
        events.push('app:location');
        return location ?? {appPath: '/fake/app', packaged: false};
      },
      firstWindow: async () => {
        events.push('app:first-window');
        return page;
      },
      close: async () => {
        events.push('app:close');
      }
    });
  const profile = {
    env: {HOME: '/fake/home'},
    tempHome: '/fake/home',
    velocettyConfigDir: '/fake/home/Velocetty',
    hyperConfigDir: '/fake/home/Hyper',
    seedFile: async ({fileName}: {fileName: string}) => `/fake/home/${fileName}`,
    cleanup: async () => {
      events.push('profile:cleanup');
    }
  } satisfies Awaited<ReturnType<typeof filmstripLaunch.createProfile>>;
  const ports: RunProbePorts = {
    ...filmstripLaunch,
    createProfile: async () => {
      events.push('profile:create');
      return profile;
    },
    mkdir: async (destination) => {
      events.push(`mkdir:${destination}`);
    },
    seedProfile: async () => {
      events.push('profile:seed');
    },
    launch: async () => {
      events.push('app:launch');
      return app;
    },
    identifyBuild: createBuildIdentityReader(async (file) => {
      events.push(`digest:${file}`);
      return 'fake-sha256';
    }),
    waitForRendererReady: async () => {
      events.push('renderer:ready');
    },
    installProbe: async () => {
      events.push('probe:install');
      return async () => {
        events.push('probe:uninstall');
      };
    },
    detectRenderer: async () => {
      events.push(`renderer:${detectedRenderer}`);
      return detectedRenderer;
    }
  };
  return {events, ports, app, page};
}

for (const mode of ['initial', 'resize', 'restored'] as const) {
  test(`the ${mode} pair brackets only its second pass and uses the supplied clock`, async () => {
    const {ports, events, writes} = scenario();
    const {reference, controlCapture, syncCapture} = await observePair(mode, 'dom', ports);
    expect(events).toEqual([
      ...(mode === 'restored' ? ['hide', 'restore', 'settle 1000'] : []),
      mode === 'initial' ? 'resize 18' : 'resize 12',
      'settle 750',
      'renderer'
    ]);
    expect(reference.hash).toBe('B');
    expect(writes.slice(3, 9)).toEqual(['\x1B[', '2J\x1B[H', 'READY ', [195], [169], ' B']);
    expect(writes.slice(10)).toEqual(['\x1B[?2026h\x1B[', '2J\x1B[H', 'READY ', [195], [169], ' B\x1B[?2026l']);
    expect(syncCapture.frames.map(({deadlineAtMs}) => deadlineAtMs)).toEqual([1050, 1050, 1050, 1050]);
    expect(verifyPair(controlCapture.frames, syncCapture.frames, true).exposed).toBe(false);
  });
}

test('restored mode waits for hide and tab restoration before resizing', async () => {
  const {ports, events} = scenario();
  let releaseRestore: (() => void) | undefined;
  const restoreGate = new Promise<void>((resolve) => {
    releaseRestore = resolve;
  });
  ports.restoreTab = async () => {
    events.push('hide');
    await restoreGate;
    events.push('restore');
  };

  const pending = observePair('restored', 'dom', ports);
  expect(events).toEqual(['hide']);
  if (!releaseRestore) throw new Error('Restore gate was not initialized');
  releaseRestore();
  await pending;

  expect(events.slice(0, 6)).toEqual(['hide', 'restore', 'settle 1000', 'resize 12', 'settle 750', 'renderer']);
});

test('a renderer switch stops capture before the terminal receives any bytes', async () => {
  const {ports, writes} = scenario();
  await expect(observePair('resize', 'canvas', ports)).rejects.toThrow('Renderer changed');
  expect(writes).toEqual([]);
});

test('the independent endpoint needs a visible final glyph and a stable repeat', async () => {
  for (const hashes of ['BBB', 'XBX']) {
    await expect(observePair('initial', 'dom', scenario(hashes).ports)).rejects.toThrow(
      'Unstable or indistinguishable'
    );
  }
});

test('runProbe rejects a runtime revision mismatch and closes both owned resources', async () => {
  const {events, ports} = launchPorts({hasInput: true, hasSynchronizedOutputMode: true}, 'dom');
  let didWork = false;
  const options = parseProbeArguments(['out', 'dev', 'electron', 'dom', '5.3']);

  await expect(
    runProbe(
      options,
      async () => {
        didWork = true;
      },
      ports
    )
  ).rejects.toThrow('xterm.js generation mismatch: labelled 5.3, running 6.0');

  expect(didWork).toBe(false);
  expect(events).toEqual([
    'mkdir:out',
    'profile:create',
    'profile:seed',
    'app:launch',
    'app:first-window',
    'renderer:ready',
    'probe:install',
    'page:wait:1500',
    'app:location',
    `digest:${artifactPathFor('dev', '/fake/app')}`,
    'page:capabilities',
    'probe:uninstall',
    'app:close',
    'profile:cleanup'
  ]);
});

test('runProbe stops at the renderer guard and closes both owned resources', async () => {
  const {events, ports} = launchPorts({hasInput: true, hasSynchronizedOutputMode: true}, 'canvas');
  let didWork = false;
  const options = parseProbeArguments(['out', 'dev', 'electron', 'dom', '6.0']);

  await expect(
    runProbe(
      options,
      async () => {
        didWork = true;
      },
      ports
    )
  ).rejects.toThrow('Unexpected renderer canvas');

  expect(didWork).toBe(false);
  expect(events.slice(-4)).toEqual(['renderer:canvas', 'probe:uninstall', 'app:close', 'profile:cleanup']);
});

test('runProbe passes the identified probe through the renderer guard', async () => {
  const {events, ports} = launchPorts({hasInput: true, hasSynchronizedOutputMode: true}, 'dom');
  let observed: {actual: string; revision: string; rounds: number} | undefined;
  const options = parseProbeArguments(['out', 'dev', 'electron', 'dom', '6.0']);

  await runProbe(
    options,
    async (probe) => {
      observed = {actual: probe.actual, revision: probe.revision, rounds: probe.rounds};
    },
    ports
  );

  expect(observed).toEqual({actual: 'dom', revision: '6.0', rounds: 1});
  expect(events.slice(-5)).toEqual([
    'page:capabilities',
    'renderer:dom',
    'probe:uninstall',
    'app:close',
    'profile:cleanup'
  ]);
});

test('detectRenderer and liveContexts inspect the active pane without mutating it', async () => {
  const cleanup = await setupHappyDom();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'WebGL2RenderingContext');
  const evaluateArguments: string[] = [];
  class FakeWebGLContext {
    isContextLost() {
      return false;
    }
  }
  const page = z
    .custom<Page>(() => true)
    .parse({
      evaluate: async <Argument, Result>(query: (argument: Argument) => Result, argument: Argument) => {
        evaluateArguments.push(String(argument));
        const before = document.body.innerHTML;
        const result = query(argument);
        expect(document.body.innerHTML).toBe(before);
        return result;
      },
      locator: (selector: string) => ({
        count: async () => document.querySelectorAll(selector).length
      })
    });

  try {
    Object.defineProperty(globalThis, 'WebGL2RenderingContext', {
      value: FakeWebGLContext,
      configurable: true
    });
    const active = document.createElement('section');
    active.className = 'term_active';
    const wrapper = document.createElement('div');
    wrapper.className = 'term_wrapper';
    Object.defineProperty(wrapper, '__reactFiber$test', {
      value: {stateNode: {webglAddon: {_renderer: {_gl: new FakeWebGLContext()}}}}
    });
    active.append(wrapper);
    document.body.append(active);

    expect(await liveContexts(page, 'active')).toBe(1);
    expect(await detectRenderer(page)).toBe('webgl');
    expect(evaluateArguments).toEqual(['.term_active .term_wrapper', '.term_active .term_wrapper']);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'WebGL2RenderingContext', previous);
    else Reflect.deleteProperty(globalThis, 'WebGL2RenderingContext');
    cleanup();
  }
});

test('the identity reader hashes the running archive and enforces the declared packaging state', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'filmstrip-'));
  try {
    const appPath = path.join(directory, 'app.asar');
    await writeFile(appPath, 'abc');
    const capabilities = {hasInput: true, hasSynchronizedOutputMode: true};
    const {app, page} = launchPorts(capabilities, 'dom', {appPath, packaged: true});
    const read = createBuildIdentityReader(digestArtifact);
    const request = {app, page, expectedGeneration: '6.0' as const};
    expect(await read({...request, entry: 'packaged'})).toEqual({
      packaged: true,
      artifact: {
        kind: 'app.asar',
        path: appPath,
        sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
      },
      xterm: {generation: '6.0', capabilities}
    });
    await expect(read({...request, entry: 'dev'})).rejects.toThrow('Expected packaged=false, running packaged=true');
    const dev = launchPorts(capabilities, 'dom');
    await expect(read({...request, app: dev.app, entry: 'packaged'})).rejects.toThrow(
      'Expected packaged=true, running packaged=false'
    );
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

for (const revision of ['5.3', '6.0']) {
  test(`startup reports the ${revision} mismatch before uninstalling the observer`, async () => {
    const {events, ports} = launchPorts({hasInput: true, hasSynchronizedOutputMode: true}, 'canvas');
    const options = parseProbeArguments(['out', 'dev', 'electron', 'dom', revision]);
    const reason = revision === '5.3' ? 'generation mismatch' : 'Unexpected renderer canvas';
    const failures: StartupFailure[] = [];
    const startupFailure = async (failure: StartupFailure) => {
      events.push('startup:evidence');
      failures.push(failure);
    };
    await expect(runProbe(options, async () => {}, {...ports, startupFailure})).rejects.toThrow(reason);
    // Assertions inside the evidence hook would be handled as secondary failures.
    expect(failures).toHaveLength(1);
    const [{build, actual, error}] = failures;
    expect(String(error)).toContain(reason);
    expect(build?.xterm.generation).toBe(revision === '5.3' ? undefined : '6.0');
    expect(actual).toBe(revision === '5.3' ? undefined : 'canvas');
    expect(events.slice(-4)).toEqual(['startup:evidence', 'probe:uninstall', 'app:close', 'profile:cleanup']);
  });
}
