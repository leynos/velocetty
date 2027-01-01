/** @file Verify the main-process handoff policy with an in-memory browser and diagnostic sink. */
import {fileURLToPath} from 'node:url';
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {terminalLinks} from '../../app/utils/terminal-links';
import {webUrl} from '../../app/utils/web-url';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

test('only canonical web destinations reach the browser and warnings omit private text', async () => {
  const opened: string[] = [];
  const failures: string[] = [];
  const links = terminalLinks(
    async (url) => {
      opened.push(url);
      throw new Error('private fixture');
    },
    (reason) => failures.push(reason),
    () => {
      throw new Error('Unexpected drop');
    }
  );
  for (const url of ['', 'about:blank', 'file:///example', 'not a URL']) {
    await links.openExternal({url});
  }
  expect(opened).toEqual([]);
  await links.openExternal({url: 'HTTPS://EXAMPLE.ORG'});
  expect(opened).toEqual(['https://example.org/']);
  expect(links.denyPopup({url: ''})).toEqual({action: 'deny'});
  expect(failures).toEqual([
    ...Array.from({length: 4}, () => 'invalid-destination'),
    'browser-handoff-failed',
    'renderer-popup-denied'
  ]);
});

test('every accepted destination is canonical, control-free HTTP or HTTPS', () => {
  const destinations = fc.oneof(fc.anything(), fc.webUrl());
  fc.assert(
    fc.property(destinations, (input) => {
      const url = webUrl(input);
      if (url === undefined) return;
      expect(input).toBeString();
      expect(String(input)).not.toMatch(/\p{Cc}/u);
      expect(['https:', 'http:']).toContain(new URL(url).protocol);
      expect(webUrl(url)).toBe(url);
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('popup denial never forwards a file or web destination as dropped session data', () => {
  const drops: unknown[] = [];
  const links = terminalLinks(
    async () => {},
    () => {},
    (data) => drops.push(data)
  );
  const destination = 'https://example.org/';
  for (const url of ['', 'about:blank', 'file:///C:/example.txt', 'http://example.org/', destination]) {
    expect(links.denyPopup({url})).toEqual({action: 'deny'});
  }
  expect(drops).toEqual([]);
  // Positive control for the same session data port.
  let prevented = false;
  links.navigate(
    {
      preventDefault: () => {
        prevented = true;
      }
    },
    destination
  );
  expect(prevented).toBeTrue();
  expect(drops).toEqual([{uid: null, data: destination}]);
});

test('navigation converts a file URL to a path and leaves other schemes alone', () => {
  const drops: unknown[] = [];
  const links = terminalLinks(
    async () => {},
    () => {},
    (data) => drops.push(data)
  );
  let prevented = 0;
  const event = {
    preventDefault: () => {
      prevented++;
    }
  };
  links.navigate(event, 'about:blank');
  expect(prevented).toBe(0);
  expect(drops).toEqual([]);
  const file = 'file:///C:/example%20file.txt';
  links.navigate(event, file);
  expect(prevented).toBe(1);
  expect(drops).toEqual([{uid: null, data: fileURLToPath(file), escaped: true}]);
});
