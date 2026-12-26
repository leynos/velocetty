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
