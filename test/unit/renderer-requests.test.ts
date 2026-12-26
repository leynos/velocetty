/** @file Verify the registered document, frame identity and closed command set. */
import {expect, test} from 'bun:test';
import {ownsDocument} from '../../app/renderer-requests';
import {requestSchemas} from '../../app/ipc/commands';
import {rendererEvent} from '../testUtils/renderer-event';

test('authorize only the registered main frame before navigation', () => {
  const event = rendererEvent();
  expect(ownsDocument(event)).toBe(true);
  expect(ownsDocument({...event, senderFrame: null})).toBe(false);
  expect(ownsDocument({...event, senderFrame: rendererEvent().senderFrame})).toBe(false);
  Object.assign(event.sender.mainFrame, {url: 'file:///other.html'});
  expect(ownsDocument(event)).toBe(false);
});
test('reject unknown capabilities and unexpected argument shapes', () => {
  expect(Object.hasOwn(requestSchemas, 'child_process.exec')).toBe(false);
  expect(requestSchemas['clipboard.readText'].safeParse(['unexpected']).success).toBe(false);
  expect(requestSchemas['clipboard.writeText'].safeParse([false]).success).toBe(false);
  expect(requestSchemas.getDecoratedConfig.safeParse(['']).success).toBe(false);
});
