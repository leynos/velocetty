/**
 * @file Pin the session identity and file submission contracts under typecheck.
 * The type-only action import avoids bootstrapping Electron for this test.
 */
import {expect, test} from 'bun:test';
import {asSessionId, type MainEvents} from '@shared/types/common';
import type {setSessionXtermTitle} from '../../lib/actions/sessions';

type Title = Parameters<typeof setSessionXtermTitle>[0];
const uid = asSessionId('target');
const title: Title = {uid, title: 'example'};
// @ts-expect-error Raw strings cannot identify the target of a title change.
const raw: Title = {uid: 'target', title: 'example'};
const executable: MainEvents['data'] = {uid, data: 'example', escaped: 'executable'};
// @ts-expect-error Arbitrary text cannot select a submission policy.
const invalid: MainEvents['data'] = {uid, data: 'example', escaped: 'insert'};

test('session input contracts retain the expected wire representation', () => {
  expect(title).toEqual(raw);
  expect(executable.escaped).not.toBe(invalid.escaped);
});
