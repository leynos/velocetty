/** @file Validate the finite replay window and session routing without a browser. */
import {expect, test} from 'bun:test';
import {replayHost} from '../browser-terminal/replay';
import {connectSession} from '../browser-terminal/session';
import type {BrowserTerminalHost, HostEvent, TerminalRequest} from '../../lib/transport';

test('credit belongs to the receiving session and cannot be returned twice', () => {
  const host = replayHost();
  const received: string[] = [];
  const unsubscribe = host.subscribe((event) => {
    received.push(event.session);
    if (event.type === 'data') host.send({type: 'credit', session: event.session, bytes: event.bytes.length});
  });
  const size = {cols: 80, rows: 24};
  for (const session of ['A', 'B']) host.send({type: 'open', session, size});
  expect(() => host.send({type: 'open', session: 'C', size})).toThrow();
  expect(() => host.send({type: 'credit', session: 'A', bytes: 1})).toThrow();
  host.send({type: 'input', session: 'B', bytes: new Uint8Array([65])});
  host.send({type: 'close', session: 'A'});
  expect(received).toEqual(['A', 'B', 'B', 'A']);
  expect(() => host.send({type: 'resize', session: 'A', size})).toThrow();
  unsubscribe();
  host.send({type: 'close', session: 'B'});
  expect(received).toHaveLength(4);
});

test('replay output respects available credit and resumes after credit returns', () => {
  const host = replayHost();
  const outputs: Uint8Array[] = [];
  host.subscribe((event) => {
    if (event.type === 'data') outputs.push(event.bytes);
  });
  host.send({type: 'open', session: 'A', size: {cols: 80, rows: 24}});
  const openingOutput = outputs.at(0);
  if (!openingOutput) throw new Error('opening the replay session did not emit its rows');

  expect(() => host.send({type: 'input', session: 'A', bytes: new Uint8Array(65_536)})).toThrow(
    'Outside replay credit'
  );
  expect(outputs).toEqual([openingOutput]);

  host.send({type: 'credit', session: 'A', bytes: openingOutput.length});
  host.send({type: 'input', session: 'A', bytes: new Uint8Array([65])});
  expect(outputs.map(({length}) => length)).toEqual([openingOutput.length, 1]);
});

test('dimensions are positive safe integers at open and resize', () => {
  for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    for (const size of [
      {rows: invalid, cols: 80},
      {cols: invalid, rows: 24}
    ]) {
      const host = replayHost();
      expect(() => host.send({type: 'open', session: 'A', size})).toThrow('Invalid terminal size');
      host.send({type: 'open', session: 'A', size: {cols: 80, rows: 24}});
      expect(() => host.send({type: 'resize', session: 'A', size})).toThrow('Invalid terminal size');
    }
  }
});

test('host exit releases the session once and ignores late parser credit', () => {
  const requests: TerminalRequest[] = [];
  const receivers = new Set<(event: HostEvent) => void>();
  const port: BrowserTerminalHost = {
    send(request) {
      requests.push(request);
    },
    subscribe(receive) {
      receivers.add(receive);
      return () => receivers.delete(receive);
    }
  };
  const callbacks: Array<() => void> = [];
  let disabled = false;
  const size = {cols: 80, rows: 24};
  const connection = connectSession(port, 'A', size, {
    write: (_bytes, done) => callbacks.push(done),
    disableInput: () => {
      disabled = true;
    }
  });
  for (const receive of receivers) {
    receive({type: 'data', session: 'A', bytes: new Uint8Array([65])});
    receive({type: 'exit', session: 'A', code: 0});
  }
  expect(disabled).toBe(true);
  expect(receivers.size).toBe(0);
  expect(callbacks).toHaveLength(1);
  callbacks[0]?.();
  connection.input('ignored');
  connection.resize(size);
  connection.close();
  expect(requests).toEqual([
    {type: 'open', session: 'A', size},
    {type: 'close', session: 'A'}
  ]);
});

test('empty input and output consume no replay credit or write callbacks', () => {
  const host = replayHost();
  const writes: number[] = [];
  const session = connectSession(
    host,
    'A',
    {cols: 80, rows: 24},
    {
      write(bytes, done) {
        writes.push(bytes.length);
        done();
      },
      disableInput() {}
    }
  );
  expect(writes).toHaveLength(1);
  const events: HostEvent[] = [];
  const unsubscribe = host.subscribe((event) => events.push(event));
  session.input('');
  host.send({type: 'input', session: 'A', bytes: new Uint8Array()});
  expect(writes).toHaveLength(1);
  expect(events).toEqual([]);
  unsubscribe();
  session.input('é');
  expect(writes.slice(1)).toEqual([2]);
  session.close();
});

test('open failure rethrows and removes its listener without sending close', () => {
  const requests: TerminalRequest[] = [];
  const listeners = new Set<(event: HostEvent) => void>();
  const openFailure = new Error('open refused');
  let unsubscribeCalls = 0;
  const port: BrowserTerminalHost = {
    send(request) {
      requests.push(request);
      if (request.type === 'open') throw openFailure;
    },
    subscribe(receive) {
      listeners.add(receive);
      return () => {
        unsubscribeCalls += 1;
        listeners.delete(receive);
      };
    }
  };
  let observedError: unknown;

  try {
    connectSession(port, 'A', {cols: 80, rows: 24}, {write: () => {}, disableInput: () => {}});
  } catch (error) {
    observedError = error;
  }

  expect(observedError).toBe(openFailure);
  expect(unsubscribeCalls).toBe(1);
  expect(listeners.size).toBe(0);
  expect(requests).toEqual([{type: 'open', session: 'A', size: {cols: 80, rows: 24}}]);
});

test('synchronous exit during open disables input and closes in delivery order', () => {
  const requests: TerminalRequest[] = [];
  const listeners = new Set<(event: HostEvent) => void>();
  const effects: string[] = [];
  let unsubscribeCalls = 0;
  const port: BrowserTerminalHost = {
    send(request) {
      requests.push(request);
      if (request.type === 'open') {
        effects.push('open:start');
        for (const receive of listeners) {
          receive({type: 'data', session: 'A', bytes: new Uint8Array([65])});
          receive({type: 'exit', session: 'A', code: 0});
        }
        effects.push('open:return');
      } else if (request.type === 'close') {
        effects.push('close');
      }
    },
    subscribe(receive) {
      listeners.add(receive);
      return () => {
        unsubscribeCalls += 1;
        listeners.delete(receive);
      };
    }
  };
  const connection = connectSession(
    port,
    'A',
    {cols: 80, rows: 24},
    {
      write: (_bytes, _done) => effects.push('data'),
      disableInput: () => effects.push('disable')
    }
  );

  expect(effects).toEqual(['open:start', 'data', 'disable', 'close', 'open:return']);
  expect(unsubscribeCalls).toBe(1);
  expect(listeners.size).toBe(0);
  expect(requests).toEqual([
    {type: 'open', session: 'A', size: {cols: 80, rows: 24}},
    {type: 'close', session: 'A'}
  ]);
  connection.close();
  expect(requests).toHaveLength(2);
});

test('a throwing initial write releases only the failed replay generation', () => {
  const host = replayHost();
  const size = {cols: 80, rows: 24};
  const failure = new Error('initial paint failed');
  const surface = {
    disableInput() {},
    write() {
      throw failure;
    }
  };
  expect(() => connectSession(host, 'A', size, surface)).toThrow(failure);
  const retry = connectSession(host, 'A', size, {
    disableInput() {},
    write(_bytes, done) {
      done();
    }
  });
  expect(() => connectSession(host, 'A', size, surface)).toThrow('Invalid replay session');
  retry.input('still open');
  retry.close();
});

test('an initial listener failure preserves a replacement opened synchronously', () => {
  const host = replayHost();
  const open = {type: 'open', session: 'A', size: {cols: 80, rows: 24}} as const;
  const unsubscribe = host.subscribe(() => {
    unsubscribe();
    host.send({type: 'close', session: 'A'});
    host.send(open);
    throw new Error('old listener failed');
  });
  expect(() => host.send(open)).toThrow('old listener failed');
  host.send({type: 'close', session: 'A'});
});

test('a stale listener cannot disable input twice or write after exit', () => {
  const effects: string[] = [];
  const listeners: Array<(event: HostEvent) => void> = [];
  const host: BrowserTerminalHost = {
    send(request) {
      effects.push(request.type);
    },
    subscribe(receive) {
      listeners.push(receive);
      return () => {
        effects.push('unsubscribe');
      };
    }
  };
  connectSession(
    host,
    'A',
    {cols: 80, rows: 24},
    {
      write(_bytes, done) {
        effects.push('write');
        done();
      },
      disableInput() {
        effects.push('disable');
      }
    }
  );
  const [receive] = listeners;
  const exit = {type: 'exit', session: 'A', code: 0} as const;
  receive(exit);
  receive(exit);
  receive({type: 'data', session: 'A', bytes: Uint8Array.of(65)});
  expect(effects).toEqual(['open', 'disable', 'unsubscribe', 'close']);
});

test('a host-initiated close lets a live session clean up before later listeners receive exit', () => {
  const host = replayHost();
  const events: string[] = [];
  const size = {cols: 80, rows: 24};
  const connection = connectSession(host, 'A', size, {
    write(_bytes, done) {
      done();
    },
    disableInput() {
      events.push('disable');
    }
  });
  host.subscribe((event) => events.push(event.type));
  const close = {type: 'close', session: 'A'} as const;
  host.send(close);
  connection.close();
  expect(events).toEqual(['disable', 'exit']);
  expect(() => host.send(close)).toThrow('Unknown session');
});

test('an exit listener cannot reopen a closing ID or leave it reserved after throwing', () => {
  const host = replayHost();
  const open = {type: 'open', session: 'A', size: {cols: 80, rows: 24}} as const;
  const close = {type: 'close', session: 'A'} as const;
  host.send(open);
  const unsubscribe = host.subscribe(() => {
    expect(() => host.send(open)).toThrow('Invalid replay session');
    throw new Error('exit failed');
  });
  expect(() => host.send(close)).toThrow('exit failed');
  unsubscribe();
  expect(() => host.send(close)).toThrow('Unknown session');
  host.send(open);
  host.send(close);
});

test('a close from the first subscriber delivers opening rows before exit to a connected terminal', () => {
  const host = replayHost();
  const size = {cols: 80, rows: 24};
  const events: string[] = [];
  const unsubscribe = host.subscribe((event) => {
    if (event.type === 'data') host.send({type: 'close', session: event.session});
  });
  const connection = connectSession(host, 'A', size, {
    write(bytes, done) {
      events.push(new TextDecoder().decode(bytes));
      done();
    },
    disableInput() {
      events.push('exit');
    }
  });
  expect(events).toEqual([Array.from({length: 80}, (_, index) => `A-${index}`).join('\r\n'), 'exit']);
  connection.close();
  unsubscribe();
  host.send({type: 'open', session: 'A', size});
  host.send({type: 'close', session: 'A'});
});

test('input sent by an earlier listener stays behind the current data for every subscriber', () => {
  const host = replayHost();
  const received: string[] = [];
  const unsubscribe = host.subscribe((event) => {
    if (event.type !== 'data') return;
    unsubscribe();
    host.send({type: 'input', session: 'A', bytes: new TextEncoder().encode('second')});
    host.send({type: 'close', session: 'A'});
  });
  host.subscribe((event) => received.push(event.type === 'exit' ? 'exit' : new TextDecoder().decode(event.bytes)));
  host.send({type: 'open', session: 'A', size: {cols: 80, rows: 24}});
  expect(received).toEqual([expect.stringContaining('A-79'), 'second', 'exit']);
});

test('a failed nested drain releases the closing ID and discards undelivered callbacks', () => {
  const host = replayHost();
  const session = 'A';
  const open = {type: 'open', session, size: {cols: 80, rows: 24}} as const;
  const stopClosing = host.subscribe(() => host.send({type: 'close', session}));
  const stopFailing = host.subscribe(() => {
    throw new Error('write failed');
  });
  const events: string[] = [];
  host.subscribe((event) => events.push(event.type));

  expect(() => host.send(open)).toThrow('write failed');
  stopClosing();
  stopFailing();
  host.send(open);
  host.send({type: 'close', session});
  expect(events).toEqual(['data', 'exit']);
});

test('nested replay input is independent of its sender and each recipient', () => {
  const host = replayHost();
  const session = 'A';
  host.send({type: 'open', session, size: {cols: 80, rows: 24}});
  const seen: number[] = [];
  host.subscribe((event) => {
    if (event.type !== 'data') return;
    if (event.bytes[0] === 1) {
      const bytes = new Uint8Array([2]);
      host.send({type: 'input', session, bytes});
      bytes.fill(3);
    }
    event.bytes.fill(4);
  });
  host.subscribe((event) => {
    if (event.type === 'data') seen.push(...event.bytes);
  });
  const bytes = new Uint8Array([1]);
  host.send({type: 'input', session, bytes});
  expect(seen).toEqual([1, 2]);
  expect(bytes[0]).toBe(1);
});
