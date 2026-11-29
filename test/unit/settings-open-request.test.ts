/**
 * @file The settings-open request a new window receives.
 *
 * The window's `did-finish-load` handler sends this payload, so a test can pin
 * both the channel and the flag that keeps the tab through the first session.
 */
import {expect, test} from 'bun:test';

import {requestSettingsSurface, SETTINGS_OPEN_REQUEST, type SettingsOpenRequest} from '../../app/settings/open-request';

test('the request targets the settings channel and keeps the first session', () => {
  const sent: {event: string; payload: SettingsOpenRequest}[] = [];

  requestSettingsSurface({emit: (event, payload) => sent.push({event, payload})});

  expect(sent).toEqual([{event: SETTINGS_OPEN_REQUEST, payload: {keepThroughInitialSession: true}}]);
});
