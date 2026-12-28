/**
 * @file Check both Electron entry points registered by window-drops.ts.
 * Fake web contents capture the real callbacks and the exact renderer RPC payload.
 */
import {expect, test} from 'bun:test';
import {registerWindowDrops, type DropWindow} from '../../app/ui/window-drops';

function missingHandler(): never {
  throw new Error('Missing window handler');
}

function windowFixture() {
  const events: unknown[] = [];
  let navigate: Parameters<DropWindow['on']>[1] = missingHandler;
  let open: Parameters<DropWindow['setWindowOpenHandler']>[0] = missingHandler;
  const window: DropWindow = {
    on(event, listener) {
      expect(event).toBe('will-navigate');
      navigate = listener;
    },
    setWindowOpenHandler(handler) {
      open = handler;
    }
  };
  registerWindowDrops(window, {emit: (event, input) => events.push({event, input})}, 'linux');
  return {navigate, open, events};
}

const link = "https://example.org/O'Brien?arg=x&mode=2";
for (const [url, data] of [
  [link, link],
  ['HTTP://EXAMPLE.ORG/a b', 'http://example.org/a%20b'],
  ['file:///tmp/two%20words', '/tmp/two words']
] as const) {
  test(`each window route sends ${url} exactly once for deferred quoting`, () => {
    const {navigate, open, events} = windowFixture();
    const expected = {event: 'session data send', input: {uid: null, data, escaped: true}};
    navigate({preventDefault: () => events.push('prevented')}, url);
    expect(events).toEqual(['prevented', expected]);
    events.length = 0;
    expect(open({url})).toEqual({action: 'deny'});
    expect(events).toEqual([expected]);
  });
}

for (const [url, action] of [
  ['about:blank', 'allow'],
  ['mailto:hello@example.org', 'allow'],
  ['file:///bad%ZZ', 'allow'],
  ['https://example.org/a\nb', 'deny'],
  ['HtTp://example.org/\u009B', 'deny'],
  ['https://[invalid', 'deny'],
  ['ht\ttps://example.org', 'deny'],
  ['\0https://example.org', 'deny']
] as const) {
  test(`refused navigation ${JSON.stringify(url)} keeps the session and returns ${action} for opens`, () => {
    const {navigate, open, events} = windowFixture();
    navigate({preventDefault: () => events.push('prevented')}, url);
    expect(open({url})).toEqual({action});
    expect(events).toEqual(['prevented']);
  });
}
