/** @file Run the renderer drop action in a separate Bun process so the transport double stays local. */
import assert from 'node:assert/strict';
import {mock} from 'bun:test';

import {registerWindowDrops} from '../../app/ui/window-drops';

const messages = [];
const transport = {
  emit(event, payload) {
    assert.equal(event, 'data');
    messages.push(payload);
  }
};
await mock.module('../../lib/transport', () => ({transport}));
const {sendSessionData} = await import('../../lib/actions/sessions');
function forward(input) {
  const action = sendSessionData(input);
  action(
    (message) => message.effect(),
    () => ({sessions: {activeUid: 'target'}})
  );
}
for (const data of JSON.parse(process.argv[2])) {
  forward({uid: null, data, escaped: true});
}
const web = process.argv[3];
const contents = {
  on(event, handler) {
    assert.equal(event, 'will-navigate');
    let prevented = false;
    handler(
      {
        preventDefault: () => {
          prevented = true;
        }
      },
      web
    );
    assert.ok(prevented);
  },
  setWindowOpenHandler() {}
};
const rpc = {
  emit(event, input) {
    assert.equal(event, 'session data send');
    forward(input);
  }
};
registerWindowDrops(contents, rpc, {
  platform: 'linux',
  warn: ({category}) => assert.fail(`Unexpected dropped link refusal: ${category}`),
  denyPopup: () => ({action: 'deny'})
});
process.stdout.write(JSON.stringify(messages));
