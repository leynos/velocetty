/** @file Exercise the one-use OS-open grants across interleaved window requests. */
import {expect, test} from 'bun:test';
import {consumeOpenPermission, permitOpen, takeDirectory} from '../../app/open-permissions';
import {rendererEvent} from '../testUtils/renderer-event';

const directory = async () => ({directory: true, executable: false});

test('two overlapping opens can complete in reverse order without transferring grants', async () => {
  const {sender} = rendererEvent();
  const other = rendererEvent().sender;
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof directory>>>();
  permitOpen(sender, '/first');
  permitOpen(sender, '/second');
  const first = consumeOpenPermission(sender, '/first', () => pending.promise);
  expect(await consumeOpenPermission(sender, '/first', directory)).toBeNull();
  expect(takeDirectory(sender, '/first')).toBe(false);
  await consumeOpenPermission(sender, '/second', directory);
  expect(takeDirectory(other, '/second')).toBe(false);
  expect(takeDirectory(sender, '/second')).toBe(true);
  pending.resolve(await directory());
  await first;
  const consumed = takeDirectory(sender, '/first');
  const replay = takeDirectory(sender, '/first');
  expect([consumed, replay]).toEqual([true, false]);
});

test('failed and ordinary file inspections never grant a directory launch', async () => {
  const {sender} = rendererEvent();
  permitOpen(sender, '/file');
  permitOpen(sender, '/file');
  await consumeOpenPermission(sender, '/file', async () => null);
  await consumeOpenPermission(sender, '/file', async () => ({directory: false, executable: true}));
  expect(await consumeOpenPermission(sender, '/file', directory)).toBeNull();
  expect(takeDirectory(sender, '/file')).toBe(false);
});
