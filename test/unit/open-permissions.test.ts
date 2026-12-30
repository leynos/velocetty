/** @file Pin read-only inspections, one-shot opens and per-window directory grants. */
import {expect, mock, test} from 'bun:test';
import type {OpenPathResult} from '@shared/ipc/bridge';
import {createOpenPermissionStore} from '../../app/open-permissions';

const directory: OpenPathResult = {kind: 'described', directory: true, executable: false};
const file: OpenPathResult = {kind: 'described', directory: false, executable: true};
const owner = {};
const other = {};

test('inspection queries are read-only and the explicit command consumes one event', async () => {
  const permissions = createOpenPermissionStore<object>();
  permissions.permitOpen(owner, '/chosen');
  const inspect = mock(async () => directory);

  const repeatedQueries = await Promise.all([
    permissions.inspectOpenPath(owner, '/chosen', inspect),
    permissions.inspectOpenPath(owner, '/chosen', inspect)
  ]);
  expect(repeatedQueries).toEqual([directory, directory]);
  expect(await permissions.inspectOpenPath(other, '/chosen', inspect)).toEqual({kind: 'not-permitted'});
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(await permissions.consumeOpenPermission(owner, '/chosen', inspect)).toEqual(directory);
  const replay = await permissions.consumeOpenPermission(owner, '/chosen', inspect);
  expect(replay).toEqual({kind: 'not-permitted'});
  expect(inspect).toHaveBeenCalledTimes(3);
  const directoryGrants = [permissions.takeDirectory(owner, '/chosen'), permissions.takeDirectory(owner, '/chosen')];
  expect(directoryGrants).toEqual([true, false]);
});

test('an in-flight open consumes its permit before inspection and cannot replay', async () => {
  const permissions = createOpenPermissionStore<object>();
  const pending = Promise.withResolvers<Exclude<OpenPathResult, {kind: 'not-permitted'}>>();
  permissions.permitOpen(owner, '/first');

  const first = permissions.consumeOpenPermission(owner, '/first', () => pending.promise);
  const replay = await permissions.consumeOpenPermission(owner, '/first', async () => directory);
  expect(replay).toEqual({
    kind: 'not-permitted'
  });
  const queryDuringOpen = await permissions.inspectOpenPath(owner, '/first', async () => directory);
  expect(queryDuringOpen).toEqual({kind: 'not-permitted'});

  pending.resolve(directory);
  expect(await first).toEqual(directory);
  expect(permissions.takeDirectory(owner, '/first')).toBe(true);
});

test('file and failed inspections consume their event without granting a directory launch', async () => {
  const permissions = createOpenPermissionStore<object>();
  const outcomes: Exclude<OpenPathResult, {kind: 'not-permitted'}>[] = [
    file,
    {kind: 'missing'},
    {kind: 'denied'},
    {kind: 'unavailable'}
  ];

  for (const [index, outcome] of outcomes.entries()) {
    const path = `/path-${index}`;
    permissions.permitOpen(owner, path);
    expect(await permissions.consumeOpenPermission(owner, path, async () => outcome)).toEqual(outcome);
    expect(permissions.takeDirectory(owner, path)).toBe(false);
  }
});

test('repeated operating-system events remain independent and cannot cross owners', async () => {
  const permissions = createOpenPermissionStore<object>();
  permissions.permitOpen(owner, '/same');
  permissions.permitOpen(owner, '/same');

  expect(await permissions.consumeOpenPermission(owner, '/same', async () => directory)).toEqual(directory);
  expect(permissions.takeDirectory(other, '/same')).toBe(false);
  expect(await permissions.consumeOpenPermission(owner, '/same', async () => directory)).toEqual(directory);
  const replay = await permissions.consumeOpenPermission(owner, '/same', async () => directory);
  expect(replay).toEqual({
    kind: 'not-permitted'
  });
  const directoryGrants = [
    permissions.takeDirectory(owner, '/same'),
    permissions.takeDirectory(owner, '/same'),
    permissions.takeDirectory(owner, '/same')
  ];
  expect(directoryGrants).toEqual([true, true, false]);
});
