/** @file Visibility policy and restore requests use explicit host ports. */
import {expect, test} from 'bun:test';
import {createOutputVisibilityController} from '../../lib/utils/output-visibility-controller';
import {TerminalOutput} from '../../lib/utils/terminal-output';

const noop = () => {};
test('controller owns document, tab and Settings eligibility and tolerates missing output', () => {
  let hidden = false;
  let listener = noop;
  const requests: Array<[string, number]> = [];
  const output = new TerminalOutput(() => noop);
  const controller = createOutputVisibilityController({
    source: {
      isDocumentHidden: () => hidden,
      subscribe(callback) {
        listener = callback;
        return noop;
      }
    },
    requestRestore: (uid, token) => requests.push([uid, token])
  });
  const state = {uid: 'session', output, isActiveRootGroup: true, isSettingsSurfaceActive: false};
  controller.sync({...state, output: undefined});
  const stop = controller.observe(() => controller.sync(state));
  hidden = true;
  listener();
  hidden = false;
  listener();
  expect(requests).toEqual([['session', 1]]);
  controller.sync({...state, isSettingsSurfaceActive: true});
  controller.sync(state);
  expect(requests).toEqual([
    ['session', 1],
    ['session', 2]
  ]);
  controller.sync({...state, isActiveRootGroup: false});
  stop();
  listener();
  expect(requests).toHaveLength(2);
  controller.sync(state);
  expect(requests).toEqual([
    ['session', 1],
    ['session', 2],
    ['session', 3]
  ]);
  output.close();
});
