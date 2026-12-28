/** @file Fault controls for synchronized screenshot comparisons. */
import {expect, test} from 'bun:test';
import {verifyPair} from '../replay/filmstrip';
const strip = (hashes: string) => [...hashes].map((hash, i) => ({hash, elapsed: i * 100}));
test('reject exposed clear, missing positive control and late observation', () => {
  const control = strip('ACPB');
  const atomic = strip('AAAB');
  expect(verifyPair(control, atomic, true).exposed).toBe(false);
  expect(() => verifyPair(control, control, true)).toThrow('Partial frame');
  expect(() => verifyPair(atomic, atomic, true)).toThrow('Insensitive');
  atomic[2].elapsed = 1001;
  expect(() => verifyPair(control, atomic, true)).toThrow('window');
});

test('a commit first seen after the deadline is not an atomic pass', () => {
  const sync = strip('AAAB');
  sync[3].elapsed = 1000;
  expect(() => verifyPair(strip('ACPB'), sync, true)).toThrow('window');
  expect(verifyPair(strip('ACPB'), sync, false).beforeTimeout).toBe(false);
});

test('a control that jumps directly from A to B is insensitive', () => {
  expect(() => verifyPair(strip('AABB'), strip('AAAB'), true)).toThrow('Insensitive');
});
