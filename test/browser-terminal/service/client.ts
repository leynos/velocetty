/** @file One-shot browser port. The launcher injects grants in memory before page startup. */
import type {BrowserTerminalHost, HostEvent} from '../../../lib/transport';
import {inputWindow} from './input';
import {decode, encode, initialCredit} from './protocol';

type Grant = {session: string; protocol: string; url: string};
declare global {
  var fixtureGrants: Grant[] | undefined;
}

/** Example: connect both panes before mounting them so no input needs buffering or replay. */
export async function connectHost(grants: Grant[]): Promise<BrowserTerminalHost> {
  const inputs = new Map<string, ReturnType<typeof inputWindow>>();
  const sockets = new Map<string, WebSocket>();
  const listeners = new Set<(event: HostEvent) => void>();
  function emit(event: HostEvent) {
    for (const receive of listeners) receive(event);
  }
  async function connect({url, protocol, session}: Grant) {
    const socket = new WebSocket(url, protocol);
    sockets.set(session, socket);
    const input = inputWindow((bytes) => socket.send(encode({type: 'input', session, bytes})));
    inputs.set(session, input);
    socket.binaryType = 'arraybuffer';
    let exited = false;
    socket.addEventListener('message', ({data}) => {
      try {
        const event = decode(session, new Uint8Array(data));
        if (event.type === 'credit') return input.acknowledge(event.bytes);
        if (event.type === 'exit') exited = true;
        if (event.type === 'exit' || event.type === 'data') emit(event);
        else socket.close();
      } catch {
        socket.close();
      }
    });
    socket.addEventListener('close', () => {
      inputs.delete(session);
      sockets.delete(session);
      if (!exited) emit({type: 'exit', session, code: 1});
    });
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve());
      socket.addEventListener('error', () => reject(new Error('Fixture unavailable')));
    });
  }
  try {
    await Promise.all(grants.map((grant) => connect(grant)));
  } catch (error) {
    for (const socket of sockets.values()) socket.close();
    throw error;
  }
  return {
    send(request) {
      const socket = sockets.get(request.session);
      if (socket?.readyState !== WebSocket.OPEN) return;
      try {
        if (request.type === 'input') return inputs.get(request.session)?.enqueue(request.bytes);
        const packet = encode(request);
        if (socket.bufferedAmount + packet.length > initialCredit * 2) return socket.close();
        socket.send(packet);
      } catch {
        socket.close();
      }
    },
    subscribe(receive) {
      listeners.add(receive);
      return () => listeners.delete(receive);
    }
  };
}
