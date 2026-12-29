/**
 * @file Exercise palette evidence paths and renderer transfers without a browser or disk.
 * Recording ports expose the exact write order and the time charged to each renderer wait.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {digest} from '../replay/digest';
import {evidencePorts} from '../replay/palette-evidence';
import {paletteInput, standaloneReplay} from '../replay/palette-policy';
import {paintAndRecordCheckpoint} from '../replay/palette-replay';
import {switchAndRecordSibling} from '../replay/palette-switch';

test('checkpoint stores raw evidence before replacing the pending reading and copying the restored PNG', async () => {
  const writes: [string, string | Buffer][] = [];
  const copies: [string, string][] = [];
  const evidence = evidencePorts('out', {
    write: async (file, data) => {
      writes.push([file, data]);
    },
    copy: async (from, to) => {
      copies.push([from, to]);
    }
  });
  const expectedDigest = digest(Buffer.from(paletteInput(1)));
  expect(await evidence.writeInputs(1)).toBe(expectedDigest);
  const picture = Buffer.from('png');
  const reading = {id: 'bel', cells: [[' ', 42]], hash: digest(picture), captureCompletedAtMs: 17};
  const pixels = [[204, 34, 51]];
  const journalled = {reading, picture};
  const commands: string[] = [];
  const result = await paintAndRecordCheckpoint(
    {
      paint: async (input) => {
        commands.push(input);
      },
      captureAndJournal: async (id) => {
        commands.push(id);
        await evidence.saveRaw(journalled);
        return {journalled, reading: {...reading, pixels}};
      },
      persist: evidence.persist
    },
    'bel',
    'paint'
  );
  expect(commands).toEqual(['paint', 'bel']);
  expect(result).toEqual({recordedId: 'bel', frame: {cells: reading.cells, pixels}});
  await evidence.saveRestored(result.recordedId);
  expect(writes).toEqual([
    [path.join('out', 'palette.ansi'), paletteInput(1)],
    [path.join('out', 'standalone.ansi'), standaloneReplay(1)],
    [path.join('out', 'bel.png'), picture],
    [path.join('out', 'bel.json'), JSON.stringify({...reading, pendingDecode: true})],
    [path.join('out', 'bel.json'), JSON.stringify({...reading, pixels})]
  ]);
  expect(copies).toEqual([[path.join('out', 'bel.png'), path.join('out', 'restored.png')]]);
});

function paneFixture(renderers: ('canvas' | 'webgl')[]) {
  const events: string[] = [];
  let elapsed = 0;
  const ports = {
    now: () => elapsed,
    wait: async (ms: number) => {
      if (ms !== 25) throw new Error('Unexpected retry interval');
      elapsed += ms;
    },
    hide: async (mode: string) => {
      events.push(mode);
      return async () => {
        events.push('restore');
      };
    },
    renderer: async () => {
      const actual = renderers.shift() ?? 'canvas';
      events.push(actual);
      return actual;
    },
    recordOther: async () => {
      events.push('record');
      return {cells: [], pixels: []};
    }
  };
  return {ports, events};
}

test('a split waits for WebGL on both sides of the sibling checkpoint', async () => {
  const {ports, events} = paneFixture(['canvas', 'webgl', 'canvas', 'webgl']);
  const {restore} = await switchAndRecordSibling(ports, 'webgl');
  expect(ports.now()).toBe(25);
  await restore();
  expect(ports.now()).toBe(50);
  expect(events).toEqual(['over-pool', 'canvas', 'webgl', 'record', 'restore', 'canvas', 'webgl']);
});

test('a hidden tab checks Canvas only after returning', async () => {
  const {ports, events} = paneFixture(['canvas']);
  const {restore} = await switchAndRecordSibling(ports, 'canvas');
  await restore();
  expect(events).toEqual(['hidden', 'record', 'restore', 'canvas']);
  expect(ports.now()).toBe(0);
});

test('a missing WebGL split fails before recording the wrong sibling', async () => {
  const {ports, events} = paneFixture([]);
  await expect(switchAndRecordSibling(ports, 'webgl')).rejects.toThrow('New split did not take WebGL');
  expect(ports.now()).toBe(15_000);
  expect(events).not.toContain('record');
});

test('the original pane must recover its renderer within the return deadline', async () => {
  const {ports} = paneFixture(['webgl']);
  const {restore} = await switchAndRecordSibling(ports, 'webgl');
  await expect(restore()).rejects.toThrow('Renderer did not return');
  expect(ports.now()).toBe(20_000);
});
