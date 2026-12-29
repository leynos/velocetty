/**
 * @file Check both Electron entry points registered by window-drops.ts.
 * Fake web contents capture the real callbacks and the exact renderer RPC payload.
 */
import {terminalLinks} from '../../app/utils/terminal-links';
import {expect, test} from 'bun:test';
import {registerWindowDrops, type DropWindow} from '../../app/ui/window-drops';

function missingHandler(): never {
  throw new Error('Missing window handler');
}

function windowFixture() {
  const events: unknown[] = [];
  const warnings: unknown[] = [];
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
  registerWindowDrops(
    window,
    {emit: (event, input) => events.push({event, input})},
    {
      platform: 'linux',
      warn: (warning) => warnings.push(warning),
      denyPopup: terminalLinks(
        async () => {
          throw new Error('unexpected handoff');
        },
        (reason) => warnings.push(reason)
      ).denyPopup
    }
  );
  return {navigate, open, events, warnings};
}

const link = "https://example.org/O'Brien?arg=x&mode=2";
for (const [url, data] of [
  [link, link],
  ['HTTP://EXAMPLE.ORG/a b', 'http://example.org/a%20b'],
  ['file:///tmp/two%20words', '/tmp/two words']
] as const) {
  test(`direct navigation sends ${url} exactly once for deferred quoting`, () => {
    const {navigate, open, events, warnings} = windowFixture();
    const expected = {event: 'session data send', input: {uid: null, data, escaped: true}};
    navigate({preventDefault: () => events.push('prevented')}, url);
    expect(events).toEqual(['prevented', expected]);
    events.length = 0;
    expect(open({url})).toEqual({action: 'deny'});
    expect(events).toEqual([]);
    expect(warnings).toEqual(['renderer-popup-denied']);
  });
}

for (const [url, action, category] of [
  ['about:blank', 'deny', 'unsupported-scheme'],
  ['mailto:hello@example.org', 'deny', 'unsupported-scheme'],
  ['file:///bad%ZZ', 'deny', 'invalid-encoding'],
  ['file:///private%20name%0Asecret', 'deny', 'control-character'],
  ['https://example.org/a\nb', 'deny', 'control-character'],
  ['HtTp://example.org/\u009B', 'deny', 'control-character'],
  ['https://[invalid', 'deny', 'malformed-url'],
  ['ht\ttps://example.org', 'deny', 'control-character'],
  ['\0https://example.org', 'deny', 'control-character']
] as const) {
  test(`refused navigation ${JSON.stringify(url)} keeps the session and returns ${action} for opens`, () => {
    const {navigate, open, events, warnings} = windowFixture();
    navigate({preventDefault: () => events.push('prevented')}, url);
    const navigation = {operation: 'dropped-link', handler: 'will-navigate', category};
    expect(warnings).toStrictEqual([navigation]);
    expect(open({url})).toEqual({action});
    expect(warnings).toStrictEqual([navigation, 'renderer-popup-denied']);
    expect(events).toEqual(['prevented']);
  });
}
