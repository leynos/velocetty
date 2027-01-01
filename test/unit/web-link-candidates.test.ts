/** @file Check URL spelling and string offsets independently of terminal layout. */
import {expect, test} from 'bun:test';
import {webLinkCandidates} from '@shared/types/web-link-candidates';

test('nested punctuation retains balanced URL parentheses and UTF-16 offsets', () => {
  const first = 'https://example.org/a(b)';
  const second = 'http://EXAMPLE.org/%2F';
  const line = `🌍 [(${first})] "${second}"`;
  expect([...webLinkCandidates(line)]).toEqual([
    {url: first, index: 5},
    {url: second, index: line.indexOf(second)}
  ]);
});

test('plain candidates exclude incomplete addresses and unsupported schemes', () => {
  expect([...webLinkCandidates('https:// file:///tmp/readme ftp://example.org/')]).toEqual([]);
});
