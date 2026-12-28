/** @file Run the renderer drop action in a separate Bun process so the transport double stays local. */
import assert from 'node:assert/strict';
import {mock} from 'bun:test';

const messages = [];
const transport = {
  emit(event, payload) {
    assert.equal(event, 'data');
    messages.push(payload);
  }
};
await mock.module('../../lib/transport', () => ({transport}));
const {sendSessionData} = await import('../../lib/actions/sessions');
for (const data of JSON.parse(process.argv[2])) {
  const action = sendSessionData({uid: null, data, escaped: true});
  action(
    (message) => message.effect(),
    () => ({sessions: {activeUid: 'target'}})
  );
}
process.stdout.write(JSON.stringify(messages));
