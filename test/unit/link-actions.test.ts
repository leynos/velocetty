/** @file Validates link menu commands, exact clipboard content, and safe failures. */
import {expect, test} from 'bun:test';
import {linkMenuItems} from '../../app/ui/link-context-menu';
import {createLinkCommandHandlers, LINK_COPY_TEXT, LINK_COPY_URL, LINK_OPEN} from '../../lib/commands/links';
import type {RendererCommandRequest} from '../../lib/command-registry-handlers';
import {linkTarget} from '@shared/types/links';

const destination = 'https://example.org/a/../b%2Fc?q=One#L42';

const request = (args: RendererCommandRequest['args']): RendererCommandRequest => {
  // SAFETY: link handlers only read args; the dispatcher supplies the other members in production.
  return {args} as RendererCommandRequest;
};

test('anchor menu captures a different destination and Unicode label', async () => {
  const opened: string[] = [];
  const copied: string[] = [];
  const commands = createLinkCommandHandlers({
    open: (url) => opened.push(url),
    copy: async (text) => {
      copied.push(text);
    }
  });
  const target = linkTarget({kind: 'anchor', url: destination, text: 'Build log ✓'});
  if (!target) throw new Error('Expected valid fixture link');
  const menu = linkMenuItems(target, (command) => {
    const handler = commands.get(command.id);
    if (!handler) throw new Error('Missing link command handler');
    void handler(request(command.args));
  });
  expect(menu.map((item) => item.label)).toEqual(['Open', 'Copy URL', 'Copy link text']);
  for (const item of menu) {
    // SAFETY: linkMenuItems sets every click callback and the test invokes only that callback.
    (item.click as () => void)();
  }
  await Promise.resolve();
  expect(opened).toEqual([destination]);
  expect(copied).toEqual([destination, 'Build log ✓']);
});

test('plain URLs have two menu actions and URL-shaped labels never replace destinations', () => {
  const target = linkTarget({kind: 'anchor', url: destination, text: 'https://wrong.example/'});
  const plain = linkTarget({kind: 'plain', url: destination});
  if (!target || !plain) throw new Error('Expected valid fixture links');
  const actions: unknown[] = [];
  const menu = linkMenuItems(target, (command) => actions.push(command));
  // SAFETY: anchor menus have three populated click callbacks by construction.
  (menu[1]?.click as () => void)();
  // SAFETY: anchor menus have three populated click callbacks by construction.
  (menu[2]?.click as () => void)();
  expect(actions).toEqual([
    {id: 'link.copyUrl', args: {url: destination}},
    {id: 'link.copyText', args: {text: 'https://wrong.example/'}}
  ]);
  expect(linkMenuItems(plain, () => {}).map((item) => item.label)).toEqual(['Open', 'Copy URL']);
});

test('invalid destinations never call the browser or clipboard', async () => {
  const opened: string[] = [];
  const copied: string[] = [];
  const handlers = createLinkCommandHandlers({
    open: (url) => opened.push(url),
    copy: async (text) => {
      copied.push(text);
    }
  });
  expect(() => handlers.get(LINK_OPEN)?.(request({url: 'file:///private'}))).toThrow(
    'Invalid external link destination'
  );
  await expect(handlers.get(LINK_COPY_URL)?.(request({url: 'javascript:alert(1)'}))).rejects.toThrow(
    'Unable to copy URL'
  );
  await handlers.get(LINK_COPY_TEXT)?.(request({text: 'Build\u001B[31m log ✓'}));
  expect(opened).toEqual([]);
  expect(copied).toEqual(['Build log ✓']);
});
