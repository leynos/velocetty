/** @file The TerminalOutput facade forwards its controlled acknowledgement scheduler. */
import {expect, test} from 'bun:test';
import {TerminalOutput} from '../../lib/utils/terminal-output';
import {acceptedOffsetTotal} from '../testUtils/accepted-offset-total';

const noop = () => {};
function fixture() {
  const tasks: Array<() => void> = [];
  const acknowledgements: number[] = [];
  const output = new TerminalOutput(undefined, {scheduleAcknowledgement: (callback) => tasks.push(callback)});
  // SAFETY: The presentation adapter only accesses opacity on this DOM fixture.
  const element = {style: {opacity: ''}} as HTMLElement;
  output.attach(
    {
      rows: 1,
      write(_data, done) {
        done();
      },
      refresh: noop,
      onRender() {
        return {dispose: noop};
      }
    },
    element
  );
  const write = (data: string) =>
    output.write({
      data,
      acknowledge: (bytes) => acknowledgements.push(bytes),
      source: {kind: 'offset', bytes: acceptedOffsetTotal(output.recordReceivedBytes(data))}
    });
  return {output, tasks, acknowledgements, write};
}

test('injected schedulers coalesce facade acknowledgements independently and respect closure', () => {
  const first = fixture();
  const second = fixture();
  first.write('é');
  first.write('😀');
  second.write('second');
  expect(first.tasks).toHaveLength(1);
  expect(second.tasks).toHaveLength(1);
  expect(first.acknowledgements).toEqual([]);
  expect(second.acknowledgements).toEqual([]);
  first.tasks.shift()?.();
  expect(first.acknowledgements).toEqual([6]);
  first.output.write({data: 'synthetic', acknowledge: noop, source: {kind: 'offset', bytes: null}});
  expect(first.tasks).toEqual([]);
  second.output.close();
  second.tasks.shift()?.();
  expect(second.acknowledgements).toEqual([]);
  first.output.close();
});
