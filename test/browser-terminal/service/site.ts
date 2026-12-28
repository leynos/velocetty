/** @file Serve only the compiled three-file fixture. Grants never travel over HTTP. */
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';

const routes = new Map([
  ['/index.html', 'text/html'],
  ['/index.html?renderer=webgl', 'text/html'],
  ['/entry.css', 'text/css'],
  ['/entry.js', 'text/javascript']
]);

function createSite() {
  const files = new Map(
    [...routes.keys()].map((name) => [name, readFileSync('target/browser-terminal-v1' + name.split('?')[0])])
  );
  let allowedHost = '';
  let socketOrigin = "'none'";
  const http = createServer((request, response) => {
    const name = request.url ?? '';
    const bytes = files.get(name);
    if (request.headers.host !== allowedHost) return response.writeHead(404).end();
    if (request.method !== 'GET' || !bytes) return response.writeHead(404).end();
    response.setHeader('Content-Type', (routes.get(name) ?? 'application/octet-stream') + '; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src " +
        socketOrigin
    );
    response.end(bytes);
  });
  return {
    http,
    admit(host: string, socket?: string) {
      if (socket) socketOrigin = new URL(socket).origin;
      allowedHost = host;
    }
  };
}

async function startService(origin: string) {
  const {launch} = await import('./launcher');
  return launch(origin);
}

/** Example: withSite(false, run) supplies an HTTP origin without loading the native PTY module. */
export async function withSite(
  live: boolean,
  run: (origin: string, grants: NonNullable<typeof globalThis.fixtureGrants>) => Promise<void>
) {
  const {http, admit} = createSite();
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  try {
    const address = http.address();
    if (!(address instanceof Object)) throw new Error('No fixture address');
    const host = '127.0.0.1:' + address.port;
    const origin = 'http://' + host;
    const service = live ? await startService(origin) : undefined;
    try {
      admit(host, service?.bootstrap[0].url);
      await run(origin, service?.bootstrap ?? []);
    } finally {
      service?.stop();
    }
  } finally {
    http.close();
    http.closeAllConnections();
  }
}
