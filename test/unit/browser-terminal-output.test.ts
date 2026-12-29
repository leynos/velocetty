/** @file Verify non-aligned output stalls and bounded input acknowledgements. */
import {expect, test} from 'bun:test';
import {acknowledgeInput, outputWindow} from '../browser-terminal/service/output';
import {decode, initialCredit} from '../browser-terminal/service/protocol';

test('a crossing PTY chunk pauses the pane and drains before exit', async () => {
  const output: Uint8Array[] = [];
  const events: string[] = [];
  const socket = {
    bufferedAmount: 0,
    send(packet: Uint8Array) {
      const message = decode('A', packet);
      if (message.type === 'data') output.push(message.bytes);
      if (message.type === 'exit') events.push('exit');
    },
    close() {
      events.push('close');
    }
  };
  const flow = outputWindow({
    socket,
    session: 'A',
    current: () => ({
      pause() {
        events.push('pause');
      },
      resume() {}
    }),
    stop: async () => {
      throw new Error('unexpected stop');
    }
  });
  const first = Buffer.alloc(initialCredit, 1);
  const second = Buffer.alloc(65_000, 2);
  const last = Buffer.alloc(1000, 3);
  await flow.append(first);
  await flow.append(second);
  await flow.append(last);
  await flow.finish(7);
  expect(events).toContain('pause');
  expect(events).not.toContain('exit');
  await flow.credit(initialCredit);
  await flow.credit(second.length + last.length - initialCredit);
  expect(Buffer.concat(output)).toEqual(Buffer.concat([first, second, last]));
  expect(events.slice(-2)).toEqual(['exit', 'close']);
});

test('a slow consumer cannot queue unbounded input acknowledgements', () => {
  const socket = {
    bufferedAmount: initialCredit - 1,
    send() {
      throw new Error('unexpected send');
    }
  };
  expect(() => acknowledgeInput(socket, 'B', 1)).toThrow('Credit backlog full');
});
