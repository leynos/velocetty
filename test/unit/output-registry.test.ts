/** @file Queries leave the renderer's output ownership and presentation unchanged. */
import {expect, test} from 'bun:test';
import {OutputRegistry} from '../../lib/utils/output-registry';
import {TerminalOutput} from '../../lib/utils/terminal-output';

test('lookup never creates, closes or presents a terminal', () => {
  let creations = 0;
  let renders = 0;
  const outputs = new OutputRegistry(() => {
    creations++;
    return new TerminalOutput();
  });
  // SAFETY: The presentation adapter only accesses opacity on this DOM fixture.
  const element = {style: {opacity: ''}} as HTMLElement;
  const output = outputs.ensureSession('known');
  output.attach(
    {
      rows: 1,
      write(_data, done) {
        done();
      },
      refresh() {
        renders++;
      },
      onRender() {
        renders++;
        return {dispose() {}};
      }
    },
    element
  );
  for (let index = 0; index < 3; index++) {
    expect(outputs.lookup('known')).toBe(output);
    expect(outputs.lookup('unknown')).toBeUndefined();
  }
  expect(creations).toBe(1);
  expect(renders).toBe(0);
  expect(element.style.opacity).toBe('');
  outputs.closeAll();
});

test('late byte reservations report closed without recreating retired output', () => {
  let creations = 0;
  const outputs = new OutputRegistry(() => {
    creations += 1;
    return new TerminalOutput();
  });
  outputs.ensureSession('retired');
  outputs.close('retired');

  expect(outputs.reserveSourceBytes('retired', 'late')).toEqual({kind: 'refused', reason: 'closed', total: 0});
  expect(outputs.lookup('retired')).toBeUndefined();
  expect(creations).toBe(1);
});
