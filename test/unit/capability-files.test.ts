/**
 * @file Check capability evidence and identity without launching Electron.
 * The same ports serve the live profile and the per-run work callback.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {z} from 'zod';
import type {Probe} from '../replay/launch';
import {createEvidence, type CapabilityPorts} from '../replay/capability-files';
import {capabilityWork, persistIdentity} from '../replay/capability-session';

function memoryPorts() {
  const files = new Map<string, string>();
  const ports: CapabilityPorts = {
    write: async (file, data) => {
      files.set(file, data);
    },
    exists: async (file) => files.has(file),
    read: async (file) => files.get(file) ?? null,
    copy: async (source, destination) => {
      const data = files.get(source);
      if (data === undefined) throw new Error(`Missing ${source}`);
      files.set(destination, data);
    },
    link: async () => {
      throw new Error('Unexpected link');
    },
    wait: async (predicate, _timeout, message) => {
      if (!(await predicate())) throw new Error(message);
    }
  };
  return {files, ports};
}

test('retain copies only existing reports and diagnostics from the profile', async () => {
  const {files, ports} = memoryPorts();
  const names = [
    'cursor.json',
    'widths.json',
    'samples.json',
    'checksum.json',
    'cursor-error',
    'width-error',
    'status'
  ];
  for (const name of [...names, 'measure', 'unrelated.json', '0-flag.ack']) files.set(path.join('home', name), name);
  const evidence = createEvidence({destination: 'out', home: 'home'}, ports);
  await evidence.retain();
  const retained = [...files.keys()].filter((file) => path.dirname(file) === 'out');
  expect(retained.toSorted()).toEqual(names.map((name) => path.join('out', name)).toSorted());
  for (const name of names) expect(files.get(path.join('out', name))).toBe(name);
});

test('concurrent work callbacks receive distinct evidence bound to each profile', async () => {
  const {files, ports} = memoryPorts();
  const work = capabilityWork(ports, async ({files: evidence, destination}) => {
    await evidence.acknowledge(destination);
    await evidence.write('runtime.json', destination);
  });
  const fake = z.custom<Probe>(() => true);
  await Promise.all(['a', 'b'].map((destination) => work(fake.parse({home: `home-${destination}`, destination}))));
  for (const id of ['a', 'b']) {
    expect(files.has(path.join(`home-${id}`, `${id}.ack`))).toBe(true);
    expect(files.get(path.join(id, 'runtime.json'))).toBe(JSON.stringify(id));
  }
});

const identity = {
  revision: '6.0',
  build: {
    packaged: true,
    artifact: {kind: 'app.asar', sha256: 'digest', path: 'app.asar'},
    xterm: {generation: '6.0', capabilities: {hasInput: true, hasSynchronizedOutputMode: true}}
  }
} as const;
for (const unicode of ['10', '11']) {
  test(`settle before checking Unicode ${unicode} and publish only a valid identity`, async () => {
    const {files, ports} = memoryPorts();
    const events: string[] = [];
    const result = persistIdentity(identity, createEvidence({destination: 'out', home: 'home'}, ports), {
      settle: async () => {
        events.push('settle');
      },
      read: async () => {
        events.push('read');
        return {unicode, renderer: 'dom'};
      }
    });
    const output = path.join('out', 'runtime.json');
    if (unicode === '11') {
      await result;
      expect(files.get(output)).toContain('"unicode":"11"');
    } else {
      await expect(result).rejects.toThrow('Expected Unicode 11');
      expect(files.has(output)).toBe(false);
    }
    expect(events).toEqual(['settle', 'read']);
  });
}
