/**
 * @file Prove that both negative controls observe their own independent signal.
 * The replay driver relies on these controls to reject corrupt observations independently of the timed PTY schedule.
 */
import {expect, test} from 'bun:test';
import {writeFinalNegativeControls} from '../replay/fault-controls';

function controlProbe(frozen?: 'cells' | 'picture') {
  let written = false;
  let painted = false;
  return {
    snapshot: async () => ({
      lines: [written && frozen !== 'cells' ? '!' : 'A'],
      cursor: [0, 0],
      columns: 1,
      rows: 1,
      buffer: 'normal',
      scrollback: 0
    }),
    picture: async () => Buffer.from(painted && frozen !== 'picture' ? 'new' : 'old'),
    corruptCell: async () => {
      written = true;
    },
    paint: async () => {
      painted = written;
    }
  };
}

test('the changed cell and stale frame are detected independently', async () => {
  expect(await writeFinalNegativeControls(controlProbe())).toEqual({
    corrupted: {cells: true, picture: false},
    stale: {cells: false, picture: true}
  });
});

for (const [signal, fault] of [
  ['cells', 'corrupt-cell'],
  ['picture', 'stale-frame']
] as const) {
  test(`a frozen ${signal} signal cannot establish the negative control`, async () => {
    await expect(writeFinalNegativeControls(controlProbe(signal))).rejects.toThrow(`Fault escaped at ${fault}`);
  });
}
