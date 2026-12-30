/** @file Verify non-aligned output stalls and bounded input acknowledgements. */
import {expect, test} from 'bun:test';
import {acknowledgeInput, outputWindow, watchTail} from '../browser-terminal/service/output';
import {decode, initialCredit} from '../browser-terminal/service/protocol';

function recordOutput() {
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
      resume() {
        events.push('resume');
      }
    }),
    stop: async () => {
      events.push('stop');
    }
  });
  return {flow, events, output, socket};
}

test('returning credit resumes a paused live PTY before subsequent output', async () => {
  const {flow, events, output} = recordOutput();
  const sent = Buffer.alloc(initialCredit, 1);
  const held = Buffer.alloc(initialCredit, 2);
  const next = Buffer.from('live');
  await flow.append(sent);
  await flow.append(held);
  expect(events.at(-1)).toBe('pause');
  expect(Buffer.concat(output)).toEqual(sent);
  await flow.credit(initialCredit);
  expect(events.at(-1)).toBe('resume');
  await flow.credit(next.length);
  await flow.append(next);
  expect(Buffer.concat(output)).toEqual(Buffer.concat([sent, held, next]));
  expect(events).not.toContain('exit');
  expect(events).not.toContain('stop');
});

test('a crossing PTY chunk pauses the pane and drains before exit', async () => {
  const {flow, events, output} = recordOutput();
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
  expect(events).not.toContain('stop');
});

test('a stalled reader can hold three pending windows but one extra byte stops the session', async () => {
  const {flow, events, output} = recordOutput();
  const sent = Buffer.alloc(initialCredit, 1);
  const pending = Buffer.alloc(initialCredit, 2);
  await flow.append(sent);
  await flow.append(pending);
  await flow.append(pending);
  await flow.append(pending);
  expect(events).not.toContain('stop');
  await flow.append(Buffer.of(3));
  expect(events.at(-1)).toBe('stop');
  expect(Buffer.concat(output)).toEqual(sent);
});

test('the socket buffer can reach one window but exceeding it stops output before another frame', async () => {
  const {flow, events, output, socket} = recordOutput();
  socket.bufferedAmount = initialCredit;
  await flow.append(Buffer.of(1));
  expect(events).not.toContain('stop');
  socket.bufferedAmount++;
  await flow.append(Buffer.of(2));
  expect(events.at(-1)).toBe('stop');
  expect(Buffer.concat(output)).toEqual(Buffer.of(1));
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

test('a stalled reader resumes after the leader exits without new credit', async () => {
  const events: string[] = [];
  let alive = true;
  const flow = watchTail(
    {
      pause() {
        events.push('pause');
      },
      resume() {
        events.push('resume');
      }
    },
    () => alive
  );
  try {
    flow.pause();
    flow.pause();
    alive = false;
    await Bun.sleep(60);
    expect(events).toEqual(['pause', 'resume']);
    flow.pause();
    expect(events.at(-1)).toBe('resume');
  } finally {
    flow.dispose();
  }
});
