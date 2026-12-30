/** @file Check descriptor restoration for serialized pool replay instrumentation. */
import {expect, test} from 'bun:test';
import {createDescriptorPatcher} from '../replay/pool-descriptor-patch';

const original = () => 'original';
const replacement = () => 'replacement';
const inherited = () => 'inherited';

test('restores the full own descriptor after patching a method', () => {
  const target = {run: original};
  Object.defineProperty(target, 'run', {
    configurable: true,
    enumerable: false,
    writable: false,
    value: original
  });
  const before = Object.getOwnPropertyDescriptor(target, 'run');

  const restore = createDescriptorPatcher()(target, 'run', replacement);
  expect(target.run()).toBe('replacement');
  expect(Object.getOwnPropertyDescriptor(target, 'run')).toMatchObject({
    configurable: true,
    enumerable: false,
    writable: true,
    value: replacement
  });

  restore();
  restore();
  expect(target.run).toBe(original);
  expect(Object.getOwnPropertyDescriptor(target, 'run')).toEqual(before);
});

test('deletes an injected own method to reveal its inherited implementation', () => {
  const target = Object.create({run: inherited});
  const restore = createDescriptorPatcher()(target, 'run', () => 'replacement');

  expect(target.run()).toBe('replacement');
  expect(Object.hasOwn(target, 'run')).toBe(true);
  restore();
  expect(Object.hasOwn(target, 'run')).toBe(false);
  expect(target.run).toBe(inherited);
});
