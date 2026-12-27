/** @file Run the Node host boundary checks after compiling the static fixture. */
import assert from 'node:assert/strict';
import {withSite} from './site';

async function checkPages(origin: string, destination: string, protocols: string[]) {
  for (const route of ['/index.html', '/index.html?renderer=webgl']) {
    const page = await fetch(origin + route);
    assert.equal(page.status, 200);
    assert.ok(page.headers.get('content-security-policy')?.endsWith('connect-src ' + destination));
    const html = await page.text();
    for (const protocol of protocols) assert.equal(html.includes(protocol), false);
  }
}

async function checkSite(live: boolean) {
  const endpoints: string[] = [];
  const failed = new Error('Host startup failed');
  const probe = withSite(live, async (origin, grants) => {
    endpoints.push(origin);
    assert.equal(grants.length, live ? 2 : 0);
    const destination = live ? new URL(grants[0].url).origin : "'none'";
    if (live) endpoints.push(destination.replace('ws:', 'http:'));
    await checkPages(
      origin,
      destination,
      grants.map((grant) => grant.protocol)
    );
    const unknown = await fetch(origin + '/bootstrap');
    assert.equal(unknown.status, 404);
    throw failed;
  });
  await assert.rejects(probe, (error) => error === failed);
  for (const endpoint of endpoints) {
    await assert.rejects(fetch(endpoint, {signal: AbortSignal.timeout(3000)}), TypeError);
  }
}
await checkSite(false);
await checkSite(true);
console.log('Both origins stopped after startup failure, public assets carried no grants');
