/** @file Pin the main-process SSH destination and the renderer boundary at type-check time.
 * The suite exercises ssh-address.
 */
import type {RendererEvents} from '@shared/types/common';
import {expect, test} from 'bun:test';
import type {SshDestination} from '../../app/utils/ssh-address';

const destination: SshDestination = {kind: 'destination', host: 'example.invalid', login: '', port: ''};
// @ts-expect-error A destination always identifies a host.
const missingHost: SshDestination = {kind: 'destination', login: '', port: ''};
// @ts-expect-error Rejected requests cannot reach the session factory.
const rejected: SshDestination = {...destination, kind: 'rejected'};
// @ts-expect-error The renderer cannot request an SSH launch.
export type RemovedEvent = RendererEvents['open ssh'];

test('only the accepted request carries both the discriminant and host', () => {
  expect(destination.kind).toBe('destination');
  expect(missingHost).not.toHaveProperty('host');
  expect(rejected.kind).not.toBe(destination.kind);
});
