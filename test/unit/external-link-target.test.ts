/** @file Keeps privileged URL validation aligned with the renderer policy. */
import {expect, test} from 'bun:test';
import {externalLinkTarget, externalWebUrl} from '../../app/ui/external-link-target';
import {linkTarget, validWebUrl} from '@shared/types/links';

test('both process boundaries preserve complete valid URLs and reject unsafe input', () => {
  for (const candidate of [
    'https://example.org/a%2Fb?q=One#L42',
    'HTTP://EXAMPLE.ORG/Path?Case=Keep#Frag',
    'http://example.org/'
  ]) {
    const result = externalWebUrl(candidate);
    expect(result).toBe(validWebUrl(candidate));
    expect(result).toBe(candidate);
  }
  for (const candidate of ['file:///private', 'javascript:alert(1)', 'https://bad host/', 'https://example.org/\n']) {
    const result = externalWebUrl(candidate);
    expect(result).toBeNull();
    expect(validWebUrl(candidate)).toBeNull();
  }
});

test('main menu boundary rejects a malformed target and preserves a labelled one', () => {
  const target = {kind: 'anchor', url: 'https://example.org/a%2Fb?q=One#L42', text: 'Build log ✓'};
  expect(externalLinkTarget(target)).toEqual(linkTarget(target));
  expect(externalLinkTarget({...target, url: 'file:///private'})).toBeNull();
  expect(externalLinkTarget({...target, text: 'Build\u001B log'})).toBeNull();
});
