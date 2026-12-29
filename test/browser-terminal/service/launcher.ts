/** @file Start a disposable local PTY pair from a trusted development host. */
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {createServer, type Server} from 'node:http';
import {WebSocketServer} from 'ws';
import {maxPayload} from './protocol';
import {attachSession} from './session';

function authorize(expected: string, provided: string | undefined) {
  if (!provided || provided.length !== expected.length) return false;
  const bytes = Buffer.from(provided);
  return bytes.length === expected.length && timingSafeEqual(bytes, Buffer.from(expected));
}

/** Example: launch('http://127.0.0.1:4173') returns private, single-use bootstrap data for A and B. */
export async function launch(origin: string) {
  validateOrigin(origin);
  const http = createServer({maxHeaderSize: 2048, headersTimeout: 3000}, (_req, res) => res.writeHead(404).end());
  http.maxConnections = 6;
  http.setTimeout(3000);
  const server = new WebSocketServer({noServer: true, maxPayload: maxPayload + 3, perMessageDeflate: false});
  const permits = new Map(['A', 'B'].map((session) => [session, 'v1.' + randomBytes(32).toString('hex')]));
  const sessionStops = new Set<() => Promise<void>>();
  const sessionStopFailures: unknown[] = [];
  let stopping: Promise<void> | undefined;
  const expiry = setTimeout(() => permits.clear(), 30_000);
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const host = loopbackAddress(http);
  const bootstrap = Array.from(permits, ([session, protocol]) => ({
    session,
    protocol,
    url: 'ws://' + host + '/' + session
  }));
  bindSockets({http, server, host, origin, permits, sessionStops, sessionStopFailures});
  function stop(): Promise<void> {
    if (stopping) return stopping;
    stopping = stopLauncher({http, server, permits, expiry, sessionStops, sessionStopFailures});
    return stopping;
  }
  return {bootstrap, stop};
}

async function stopLauncher({
  http,
  server,
  permits,
  expiry,
  sessionStops,
  sessionStopFailures
}: {
  http: Server;
  server: WebSocketServer;
  permits: Map<string, string>;
  expiry: NodeJS.Timeout;
  sessionStops: Set<() => Promise<void>>;
  sessionStopFailures: unknown[];
}): Promise<void> {
  clearTimeout(expiry);
  permits.clear();

  const pending = [
    ...[...sessionStops].map((stopSession) => Promise.resolve().then(stopSession)),
    closeWebSocketServer(server),
    closeHttpServer(http)
  ];
  http.closeAllConnections();
  const failures = [...sessionStopFailures, ...rejectionReasons(await Promise.allSettled(pending))];
  if (failures.length > 0) throw new AggregateError(failures, 'Failed to stop the local PTY service');
}

function closeWebSocketServer(server: WebSocketServer): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function closeHttpServer(http: Server): Promise<void> {
  return new Promise((resolve, reject) => http.close((error) => (error ? reject(error) : resolve())));
}

function rejectionReasons(results: readonly PromiseSettledResult<unknown>[]): unknown[] {
  return results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
}

function validateOrigin(origin: string) {
  const url = new URL(origin);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('Loopback required');
  if (url.origin !== origin || !url.port) throw new Error('Explicit origin required');
}
function loopbackAddress(http: Server) {
  const address = http.address();
  if (address instanceof Object) return '127.0.0.1:' + address.port;
  throw new Error('Missing port');
}
function bindSockets({
  http,
  server,
  host,
  origin,
  permits,
  sessionStops,
  sessionStopFailures
}: {
  http: Server;
  server: WebSocketServer;
  host: string;
  origin: string;
  permits: Map<string, string>;
  sessionStops: Set<() => Promise<void>>;
  sessionStopFailures: unknown[];
}) {
  http.on('upgrade', (req, socket, head) => {
    const session = req.url?.slice(1) ?? '';
    const permit = permits.get(session);
    if (req.headers.origin !== origin || req.headers.host !== host) return socket.destroy();
    if (!permit || !authorize(permit, req.headers['sec-websocket-protocol'])) return socket.destroy();
    permits.delete(session);
    server.handleUpgrade(req, socket, head, (client) => {
      const stopSession = attachSession(client, session);
      sessionStops.add(stopSession);
      client.once('close', () => {
        void stopSession().catch((error: unknown) => sessionStopFailures.push(error));
      });
    });
  });
}
