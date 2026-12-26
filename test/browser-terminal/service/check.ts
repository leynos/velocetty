/** @file Node integration probe for two disposable loopback PTYs. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {launch} from './launcher';
import {decode, encode} from './protocol';

const origin = 'http://127.0.0.1:4173';
const {bootstrap, stop} = await launch(origin);
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
const [a, b] = bootstrap;
function connect(grant: typeof a, source = origin) {
  return new WebSocket(grant.url, grant.protocol, {origin: source});
}
async function terminal(grant: typeof a) {
  const socket = connect(grant);
  const {session} = grant;
  let output = '';
  const decoder = new TextDecoder();
  let credit = true;
  const waitFor = async (value: string) => {
    for (let tick = 0; tick < 300; tick += 1) {
      if (value === 'pid' ? /PID=(\d+)!/.test(output) : output.includes(value)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Missing fixture barrier');
  };
  socket.on('message', (bytes: Buffer) => {
    const message = decode(session, bytes);
    if (message.type !== 'data') return;
    output += decoder.decode(message.bytes, {stream: true});
    if (credit) socket.send(encode({type: 'credit', session, bytes: message.bytes.length}));
  });
  await once(socket, 'open');
  socket.send(encode({type: 'open', session, size: {cols: 80, rows: 24}}));
  await waitFor('fixture> ');
  socket.send(encode({type: 'input', session, bytes: new TextEncoder().encode('echo PID=$$!\n')}));
  await waitFor('pid');
  const pid = Number(/PID=(\d+)!/.exec(output)?.[1]);
  assert.ok(pid > 1);
  const input = (text: string) => socket.send(encode({type: 'input', session, bytes: new TextEncoder().encode(text)}));
  return {
    socket,
    pid,
    input,
    waitFor,
    stall: () => {
      credit = false;
    },
    resize: () => socket.send(encode({type: 'resize', session, size: {cols: 97, rows: 31}}))
  };
}
try {
  await assert.rejects(once(connect(a, 'http://127.0.0.1:4174'), 'open'));
  await assert.rejects(once(connect({...a, protocol: 'wrong'}), 'open'));
  const first = await terminal(a);
  const second = await terminal(b);
  await assert.rejects(once(connect(a), 'open'));
  first.stall();
  first.input("printf '%090000d' 1\n");
  second.resize();
  second.input("stty size; printf '\\303'; sleep 0.1; printf '\\251\\033['; sleep 0.1; printf '31mDONE'\n");
  await second.waitFor('31 97');
  await second.waitFor('é\x1B[31mDONE');
  first.socket.terminate();
  const closed = once(second.socket, 'close');
  second.input('exit\n');
  await closed;
  await new Promise((resolve) => setTimeout(resolve, 300));
  for (const {pid} of [first, second]) assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'});
  console.log('Two PTYs, origin, single-use admission, resize, split output, stalled peer and exit passed');
} finally {
  stop();
}
