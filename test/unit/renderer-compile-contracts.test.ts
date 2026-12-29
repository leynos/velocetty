/** @file Pin the renderer event vocabulary checked by the main process. */
import {expect, test} from 'bun:test';
import {asSessionId} from '@shared/types/common';
import type {MainEvents, RendererType} from '@shared/types/common';

// @ts-expect-error Canvas was retired when the built-in DOM fallback was adopted.
const retiredRenderer: RendererType = 'Canvas';

const retiredEvent: MainEvents['info renderer'] = {
  uid: asSessionId('legacy'),
  // @ts-expect-error Renderer events cannot report the retired Canvas backend.
  type: 'Canvas'
};

const supportedRenderers: RendererType[] = ['WebGL', 'DOM'];

test('the renderer vocabulary still admits both supported backends', () => {
  expect(supportedRenderers).toEqual(['WebGL', 'DOM']);
  expect([retiredRenderer, retiredEvent.uid]).toHaveLength(2);
});
