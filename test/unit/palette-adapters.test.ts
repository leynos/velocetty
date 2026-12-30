/**
 * @file Exercise palette evidence paths and renderer transfers without a browser or disk.
 * Recording ports expose the exact write order and the time charged to each renderer wait.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {digest} from '../replay/digest';
import {archivedCell, serializeEvidence} from '../replay/palette-archive';
import {evidencePorts} from '../replay/palette-evidence';
import {paletteInput, standaloneReplay, image, frames, reset} from '../replay/palette-input';
import {runPalette, type PaletteBrowser} from '../replay/palette';
import {sampleGrid} from '../replay/palette-grid';
import {archivedCells, referenceFrame, sampleRow} from './palette-fixtures';
import {paintAndRecordCheckpoint} from '../replay/palette-replay';
import {switchAndRecordSibling} from '../replay/palette-switch';

test('archived cells survive report and sidecar round trips without swapping attributes', () => {
  const {cells} = referenceFrame();
  expect(archivedCells.map((tuple) => archivedCell.parse(tuple))).toEqual(cells);
  const empty = {results: [], checkpoints: {}, restoration: {interrupted: true as const, samples: []}};
  const reference = referenceFrame();
  expect(serializeEvidence({...empty, reference})).toBe(
    JSON.stringify({...empty, reference: {...reference, cells: archivedCells}})
  );
  expect(archivedCell.safeParse(archivedCells[0].slice(1)).success).toBe(false);
  expect(archivedCell.safeParse([...archivedCells[0].slice(0, 7), 1]).success).toBe(false);
});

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
  const reading = {
    id: 'bel',
    cellWidth: 1,
    cells: referenceFrame().cells,
    hash: digest(picture),
    captureCompletedAtMs: 17
  };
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
    [path.join('out', 'bel.json'), JSON.stringify({...reading, cells: archivedCells, pendingDecode: true})],
    [path.join('out', 'bel.json'), JSON.stringify({...reading, cells: archivedCells, pixels})]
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

const probe = {
  actual: 'webgl',
  rounds: 1,
  destination: 'output',
  build: {
    packaged: true,
    artifact: {kind: 'app.asar', path: 'test', sha256: 'a'.repeat(64)},
    xterm: {generation: '5.3', capabilities: {hasInput: false, hasSynchronizedOutputMode: false}}
  }
} as const;

function recordingBrowser() {
  const events: string[] = [];
  const {cells, pixels} = referenceFrame();
  const colours = {[frames[0]]: [204, 34, 51], [frames[1]]: [34, 85, 204]};
  const screens = new Map<string, Buffer>();
  let active = 'original';
  const browser: PaletteBrowser<string> = {
    activeTerminalHandle: async () => {
      events.push(`handle ${active}`);
      return active;
    },
    sameTerminal: async (term, original) => {
      events.push(`compare ${term} ${original}`);
      return term === original;
    },
    dispose: async (term) => {
      events.push(`dispose ${term}`);
    },
    liveContexts: async () => {
      events.push('contexts');
      return 1;
    },
    hide: async (mode) => {
      events.push(mode);
      active = 'other';
      return async () => {
        events.push('return');
        active = 'original';
      };
    },
    detectRenderer: async () => {
      events.push(`detect ${active}`);
      return 'webgl';
    },
    paint: async (term, input) => {
      events.push(`paint ${term} ${input}`);
      const rgb = colours[input] ?? pixels[0];
      screens.set(term, sampleRow([rgb, rgb, rgb, ...pixels.slice(3)]));
    },
    readCells: async (term) => {
      events.push(`cells ${term}`);
      return {cells, cellWidth: 1};
    },
    screenshot: async () => {
      events.push(`image ${active}`);
      const screen = screens.get(active);
      if (!screen) throw new Error('No painted screen');
      return screen;
    },
    decode: async (picture) => {
      events.push('decode');
      return {width: 5, height: 1, bitmap: picture.toString('base64')};
    }
  };
  return {browser, events};
}

function recordingRun() {
  const files = new Map<string, string>();
  const {browser, events} = recordingBrowser();
  const writer = {
    write: async (file: string, data: string | Buffer) => {
      files.set(path.basename(file), data.toString());
    },
    copy: async (from: string, to: string) => {
      events.push(`copy ${path.basename(from)} ${path.basename(to)}`);
    }
  };
  const timer = {
    now: () => 200,
    wait: async () => {
      throw new Error('Unexpected wait');
    }
  };
  const read = (file: string) => JSON.parse(files.get(file) ?? 'null');
  return {events, browser, writer, read, run: () => runPalette(probe, {writer, timer, browser})};
}

const capture = (term: string) => [`cells ${term}`, `image ${term}`, 'decode'];
const checkpoint = (term: string, text: string) => [`paint ${term} ${text}`, ...capture(term)];

test('runPalette reads the original renderer twice after the sibling without recovery input', async () => {
  const {events, run, read} = recordingRun();
  await run();
  expect(events).toEqual([
    'handle original',
    'contexts',
    ...checkpoint('original', image),
    ...checkpoint('original', frames[0]),
    ...checkpoint('original', frames[1]),
    'over-pool',
    'detect other',
    'handle other',
    'compare other original',
    ...checkpoint('other', image),
    'dispose other',
    'return',
    'detect original',
    ...capture('original'),
    ...capture('original'),
    'copy restored-2.png restored.png',
    ...checkpoint('original', reset),
    `paint original ${reset}`,
    'dispose original'
  ]);
  const report = read('palette.json');
  expect(report).toMatchObject({contexts: 1, restoration: {stable: true}});
  expect(report.restoration.samples[0].cells).toEqual(archivedCells);
});

test('a reused terminal handle cannot masquerade as an independent sibling', async () => {
  const {browser, events, run} = recordingRun();
  browser.sameTerminal = async () => true;
  await expect(run()).rejects.toThrow('Expected another pane');
  expect(events.slice(-3)).toEqual(['dispose other', `paint original ${reset}`, 'dispose original']);
});

for (const [reason, width, bitmap] of [
  ['invalid-size', 4, Buffer.alloc(16)],
  ['control-absent', 5, Buffer.alloc(20)],
  ['control-clipped', 5, Buffer.concat([Buffer.from([48, 32, 16, 255]), Buffer.alloc(16)])]
] as const) {
  test(`a sample flagged ${reason} retains the same diagnostic in the checkpoint and final report`, async () => {
    const {browser, read, run} = recordingRun();
    browser.decode = async () => ({width, height: 1, bitmap: bitmap.toString('base64')});
    await expect(run()).rejects.toThrow(`Missing true-colour control (${reason}) at reference`);
    const failed = read('reference.json');
    expect(failed).toMatchObject({pixels: null, reason, id: 'reference'});
    expect(read('palette.json')).toMatchObject({samplingFailure: failed});
  });
}

test('a failed classified sidecar write preserves its sample in the interrupted report', async () => {
  const {writer, run, read} = recordingRun();
  const save = writer.write;
  writer.write = async (file, data) => {
    if (path.basename(file) === 'restored-first.json' && data.toString().includes('"comparison"'))
      throw new Error('sidecar failed');
    await save(file, data);
  };
  await expect(run()).rejects.toThrow('sidecar failed');
  expect(read('restored-first.json')).toMatchObject({pendingDecode: true});
  expect(read('palette.json')).toMatchObject({
    restoration: {interrupted: true, samples: [{id: 'restored-first', comparison: 'current'}]}
  });
});

test('a truncated two-pixel control cannot shrink the grid or borrow a pixel from the next row', () => {
  const pixels = [
    [1, 2, 3],
    [4, 5, 6],
    [7, 8, 9],
    [0, 0, 0],
    [16, 32, 48]
  ];
  const full = sampleRow(pixels.flatMap((colour) => [colour, colour]));
  const grid = {width: 10, height: 1, cellWidth: 2};
  expect(sampleGrid(full, grid)).toEqual({ok: true, pixels});
  const cropped = full.subarray(0, -4);
  const clipped = {ok: false, reason: 'control-clipped'} as const;
  expect(sampleGrid(cropped, {...grid, width: 9})).toEqual(clipped);
  const padded = Buffer.concat([cropped, Buffer.alloc(4)]);
  expect(sampleGrid(padded, grid)).toEqual(clipped);
  const nextLine = Buffer.concat([full.subarray(-4), Buffer.alloc(32)]);
  expect(sampleGrid(Buffer.concat([cropped, nextLine]), {...grid, width: 9, height: 2})).toEqual(clipped);
  expect(sampleGrid(full, {...grid, cellWidth: 0})).toEqual({ok: false, reason: 'invalid-size'});
});

test('a clipped first restoration is retained as missing control before an intact pair', async () => {
  const {browser, run, read} = recordingRun();
  const cells = browser.readCells;
  const decode = browser.decode;
  let captures = 0;
  browser.readCells = async (term) => {
    captures++;
    const sample = await cells(term);
    return captures === 5 ? {...sample, cellWidth: 2} : sample;
  };
  browser.decode = async (picture) => {
    if (captures !== 5) return decode(picture);
    const row = sampleRow(referenceFrame().pixels.flatMap((colour) => [colour, colour]));
    return {width: 9, height: 1, bitmap: row.subarray(0, -4).toString('base64')};
  };
  await run();
  const first = read('restored-first.json');
  expect(first).toMatchObject({cellWidth: 2, pixels: null, reason: 'control-clipped', comparison: 'missing-control'});
  const {restoration} = read('palette.json');
  expect(restoration.samples[0]).toEqual(first);
  expect(restoration).toMatchObject({delayed: true, stable: true, firstFrameCurrent: false});
});

test('a matching renderer detected after the split deadline is too late', async () => {
  const {ports, events} = paneFixture(['webgl']);
  let elapsed = 0;
  const delayed = {
    ...ports,
    now: () => elapsed,
    renderer: async () => {
      elapsed += 15_001;
      return ports.renderer();
    }
  };
  await expect(switchAndRecordSibling(delayed, 'webgl')).rejects.toThrow('New split did not take WebGL');
  expect(events).not.toContain('record');
});
