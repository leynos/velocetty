/** @file Verify the main-process handoff policy with an in-memory browser and diagnostic sink. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {terminalLinks} from '../../app/utils/terminal-links';
import {webUrl} from '../../app/utils/web-url';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

test('only valid web destinations reach the browser without rewriting them', async () => {
  const opened: string[] = [];
  const failures: string[] = [];
  const links = terminalLinks(
    async (url) => {
      opened.push(url);
      throw new Error('private fixture');
    },
    (reason) => failures.push(reason)
  );
  for (const url of ['', 'about:blank', 'file:///example', 'not a URL']) {
    await links.openExternal({url});
  }
  expect(opened).toEqual([]);
  await links.openExternal({url: 'HTTPS://EXAMPLE.ORG'});
  const unusual = 'https://example.org/a/../b%2Fc?q=One#L42';
  await links.openExternal({url: unusual});
  expect(opened).toEqual(['HTTPS://EXAMPLE.ORG', unusual]);
  expect(links.denyPopup({url: ''})).toEqual({action: 'deny'});
  expect(failures).toEqual([
    ...Array.from({length: 4}, () => 'invalid-destination'),
    'browser-handoff-failed',
    'browser-handoff-failed',
    'renderer-popup-denied'
  ]);
});

test('every accepted destination is unchanged, control-free HTTP or HTTPS', () => {
  const destinations = fc.oneof(fc.anything(), fc.webUrl());
  fc.assert(
    fc.property(destinations, (input) => {
      const url = webUrl(input);
      if (url === undefined) return;
      expect(input).toBe(url);
      expect(url).not.toMatch(/\p{Cc}/u);
      expect(['https:', 'http:']).toContain(new URL(url).protocol);
      expect(webUrl(url)).toBe(url);
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('popup denial reports failure without forwarding a destination', () => {
  const links = terminalLinks(
    async () => {},
    () => {}
  );
  const destination = 'https://example.org/';
  for (const url of ['', 'about:blank', 'file:///C:/example.txt', 'http://example.org/', destination]) {
    expect(links.denyPopup({url})).toEqual({action: 'deny'});
  }
  expect(links.denyPopup({url: destination})).toEqual({action: 'deny'});
});
