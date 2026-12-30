/** @file Check probe teardown before app and profile cleanup on both loss outcomes. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import {runReplay, type ReplayRequest} from '../replay/run';
import {replayTestRequest, unusedPorts} from '../testUtils/replay-request';

for (const fails of [true, false]) {
  test(`loss uninstalls the probe before shutting down on ${fails ? 'failure' : 'success'}`, async () => {
    const events: string[] = [];
    const ports = unusedPorts();
    const error = new Error('No WebGL context');
    let preparedPage: Page | undefined;
    const request = replayTestRequest(
      {
        ...ports,
        commands: {
          ...ports.commands,
          prepare: async (page, home, size, io) => {
            preparedPage = page;
            expect(home).toBe('fake-home');
            expect(size).toBeNull();
            expect(io).toBe(ports.pty);
            events.push('prepare');
            return async () => {
              events.push('uninstall');
            };
          },
          exerciseLoss: async (page, destination) => {
            expect(preparedPage).toBe(page);
            expect(destination).toBe('unused-evidence');
            events.push('loss');
            if (fails) throw error;
          }
        }
      },
      events
    );
    request.config.pass = {kind: 'loss'};
    const evidence: ReplayRequest['ports']['evidence'] = {
      createEvidence: (destination) => ({
        ...request.ports.evidence.createEvidence(destination),
        failure: async (mode, _fixture, reason) => {
          expect(mode).toBe('loss');
          expect(reason).toBe(error);
          events.push('report');
        }
      })
    };
    const options = {...request, ports: {...request.ports, evidence}};
    const replay = runReplay(options);
    await (fails ? expect(replay).rejects.toBe(error) : replay);
    expect(events).toEqual([
      'prepare',
      'loss',
      'uninstall',
      ...(fails ? ['report'] : []),
      'app-close',
      'profile-cleanup'
    ]);
  });
}
