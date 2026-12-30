/** @file Exercise the scrolling-region boundaries without a shell, display or Electron process. */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileChannel, fileExists} from '../replay/scrolling-region/channel';
import {createDelivery} from '../replay/scrolling-region/delivery';
import {rendererBackend, runScrollingRegion} from '../replay/scrolling-region/launch';
import {buildScrollingRegionTrace, stressChunks, stressCycles} from '../replay/scrolling-region/oracle';
import {captureScreen} from '../replay/scrolling-region/pixel-capture';
import {runReport} from '../replay/scrolling-region/report';
import {parseRegionOptions} from '../replay/scrolling-region/run';

test('the PTY acknowledges a binary block only after the shell removes go', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'region-channel-'));
  try {
    const channel = fileChannel(home);
    const bytes = Buffer.from([27, 0, 255]);
    await channel.send(bytes);
    expect(await readFile(path.join(home, 'block'))).toEqual(bytes);
    const go = path.join(home, 'go');
    expect(await fileExists(go)).toBe(true);
    expect(await channel.acknowledged()).toBe(false);
    await rm(go);
    expect(await fileExists(go)).toBe(false);
    expect(await channel.acknowledged()).toBe(true);
  } finally {
    await rm(home, {recursive: true, force: true});
  }
});

test('invalid paths propagate through acknowledgement instead of masquerading as missing files', async () => {
  const invalid = 'bad\x00path';
  await expect(fileExists(invalid)).rejects.toMatchObject({code: 'ERR_INVALID_ARG_VALUE'});
  await expect(fileChannel(invalid).acknowledged()).rejects.toMatchObject({code: 'ERR_INVALID_ARG_VALUE'});
});

test('delivery waits for acknowledgement and the cumulative parser prefix after each chunk', async () => {
  const first = buildScrollingRegionTrace()[0];
  const prefix = Buffer.from('prior');
  const events: string[] = [];
  let parsed = prefix.length;
  const delivery = createDelivery(
    {
      send: async (bytes) => {
        const block = Buffer.from(bytes);
        events.push(block.toString('hex'));
        if (block.toString() !== 'REGION-PROBE') parsed += block.length;
      },
      acknowledged: async () => {
        events.push('ack');
        return true;
      }
    },
    async () => {
      events.push('parser');
      return parsed;
    },
    async (predicate, timeout, message) => {
      expect(timeout).toBe(10_000);
      if (message === 'Parser checkpoint timed out') {
        parsed--;
        expect(await predicate()).toBe(false);
        parsed++;
      }
      expect(await predicate()).toBe(true);
    }
  );
  await delivery.handshake();
  const result = await delivery.deliverChunks(first, 0, prefix);
  expect(result).toEqual(Buffer.concat([prefix, first.bytes]));
  expect(events).toEqual([
    Buffer.from('REGION-PROBE').toString('hex'),
    'ack',
    ...stressChunks(first.bytes, 0).flatMap((chunk) => [Buffer.from(chunk).toString('hex'), 'ack', 'parser', 'parser'])
  ]);
});

test('capture clips to device pixels and refuses a missing screen before screenshot', async () => {
  const png = Buffer.from('image');
  const calls: unknown[] = [];
  const screen = {
    bounds: async () => ({x: 1, y: 2, width: 3, height: 4}),
    scale: async () => 2,
    screenshot: async (options: unknown) => {
      calls.push(options);
      return png;
    }
  };
  expect(await captureScreen(screen)).toBe(png);
  await expect(captureScreen({...screen, bounds: async () => null})).rejects.toThrow('Terminal screen has no bounds');
  expect(calls).toEqual([{clip: {x: 2, y: 4, width: 6, height: 8}, scale: 'device'}]);
});

test('backend queries only read live counts and avoid inspecting DOM rows for WebGL', async () => {
  for (const [contexts, rows, expected] of [
    [1, 1, 'webgl'],
    [0, 1, 'dom'],
    [0, 0, 'canvas']
  ] as const) {
    const state = Object.freeze({contexts, rows});
    let rowReads = 0;
    expect(
      await rendererBackend(
        async () => state.contexts,
        async () => {
          rowReads++;
          return state.rows;
        }
      )
    ).toBe(expected);
    expect(rowReads).toBe(contexts ? 0 : 1);
    expect(state).toEqual({contexts, rows});
  }
});

const build = {
  buildRoot: 'candidate',
  backend: 'dom',
  requestedRenderer: 'dom',
  xterm: '6.0.0',
  electron: '45.2.1'
} as const;
for (const isStress of [false, true]) {
  test(`report prepares once and persists each cycle in order (stress ${isStress})`, async () => {
    const events: string[] = [];
    const result = await runReport(
      {build, destination: 'logs', isStress},
      {
        createDirectory: async (dir) => {
          events.push(`create ${dir}`);
        },
        prepare: async () => {
          events.push('prepare');
        },
        runCycle: async (cycle) => {
          events.push(`run ${cycle}`);
          return {captures: []};
        },
        writeCycle: async (cycle, dir, identity) => {
          expect(identity).toBe(build);
          expect(cycle).toEqual({captures: []});
          events.push(`write ${dir}`);
          return [];
        }
      }
    );
    const cycles = isStress ? stressCycles : 1;
    expect(result.trace.cycles).toBe(cycles);
    expect(result.samples).toHaveLength(cycles);
    expect(events).toEqual(
      Array.from({length: cycles}, (_, i) => {
        const dir = path.join('logs', isStress ? `cycle-${String(i).padStart(2, '0')}` : 'short');
        return [`create ${dir}`, ...(i === 0 ? ['prepare'] : []), `run ${isStress ? i : -1}`, `write ${dir}`];
      }).flat()
    );
  });
}

test('a setup failure reaches the evidence writer and stops the report', async () => {
  const failure = new Error('no paint');
  const events: string[] = [];
  await expect(
    runReport(
      {build, destination: 'logs', isStress: true},
      {
        createDirectory: async () => {
          events.push('create');
        },
        prepare: async () => {
          throw failure;
        },
        runCycle: async () => {
          events.push('unexpected');
          return {captures: []};
        },
        writeCycle: async (result) => {
          events.push('persist');
          expect(result).toEqual({captures: [], error: failure});
          throw failure;
        }
      }
    )
  ).rejects.toBe(failure);
  expect(events).toEqual(['create', 'persist']);
});

test('CLI values are resolved independently of the current process', () => {
  const argv = ['bun', 'run.ts', 'logs', '--canvas', '--dom', '--stress'];
  expect(parseRegionOptions(argv, {BAUD_APP_ROOT: 'app', BAUD_DISABLE_GPU: '1'}, '/work')).toEqual({
    destination: 'logs',
    buildRoot: path.resolve('/work', 'app'),
    isStress: true,
    requestedRenderer: 'dom',
    gpuFlags: ['--disable-gpu', '--ozone-platform=x11']
  });
  expect(() => parseRegionOptions([], {}, '/work')).toThrow('Pass a scratch evidence directory');
});

test('an aborted report releases the probe, app and profile in reverse order', async () => {
  const calls: string[] = [];
  const record = async (label: string) => {
    calls.push(label);
  };
  const options = parseRegionOptions(['bun', 'run.ts', 'logs', '--dom'], {}, '/work');
  await expect(
    runScrollingRegion(options, {
      createEnvironment: async () => ({
        tempHome: 'home',
        velocettyConfigDir: 'config',
        env: {},
        cleanup: () => record('clean'),
        seedFile: async (request) => {
          await record('seed');
          return request.fileName;
        }
      }),
      launch: async (config) => {
        expect(config?.env).toMatchObject({LANG: 'C.UTF-8', RUN_E2E: '1'});
        return {firstWindow: async () => 'window', close: () => record('close')};
      },
      ready: async (page) => record(`ready ${page}`),
      backend: async () => 'dom',
      exists: async () => true,
      readVersion: async (_, manifest) => {
        await record(manifest);
        return manifest.includes('electron') ? build.electron : build.xterm;
      },
      install: async () => {
        await record('install');
        return () => record('uninstall');
      },
      report: async (_, home, request) => {
        expect(home).toBe('home');
        expect(request.build).toEqual({...build, buildRoot: options.buildRoot});
        throw new Error('stop report');
      }
    })
  ).rejects.toThrow('stop report');
  expect(calls).toEqual([
    'seed',
    'ready window',
    'node_modules/@xterm/xterm/package.json',
    'node_modules/electron/package.json',
    'install',
    'uninstall',
    'close',
    'clean'
  ]);
});
