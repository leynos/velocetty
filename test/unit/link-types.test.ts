/** @file Compile-time contracts for captured targets and link action arguments. */
import {expect, test} from 'bun:test';
import type {LinkMenuCommand, LinkTarget} from '@shared/types/links';

const url = 'https://example.org/';
const anchor: LinkTarget = {kind: 'anchor', url, text: 'Example'};
const open: LinkMenuCommand = {id: 'link.open', args: {url}};

// @ts-expect-error Explicit labels must travel with the anchor.
const missing: LinkTarget = {kind: 'anchor', url};
// @ts-expect-error Automatic URL detection cannot supply a separate label.
const unexpected: LinkTarget = {kind: 'plain', url, text: 'Example'};
// @ts-expect-error An Open action cannot infer a destination from text.
const wrongOpen: LinkMenuCommand = {id: 'link.open', args: {text: 'Example'}};
// @ts-expect-error Copy URL needs a captured destination.
const wrongUrl: LinkMenuCommand = {id: 'link.copyUrl', args: {text: 'Example'}};
// @ts-expect-error Copy link text needs a captured label.
const wrongText: LinkMenuCommand = {id: 'link.copyText', args: {url}};

test('the contract fixtures stay in the type-checking project', () => {
  expect(anchor.url).toBe(open.args.url);
  expect([missing, unexpected, wrongOpen, wrongUrl, wrongText]).toHaveLength(5);
});
