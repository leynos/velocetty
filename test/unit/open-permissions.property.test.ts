/** @file Model per-window open permits and one-shot directory grants across generated command sequences. */
import {expect, test} from 'bun:test';
import type {OpenPathResult} from '@shared/ipc/bridge';
import fc from 'fast-check';
import {createOpenPermissionStore, type OpenPermissionStore} from '../../app/open-permissions';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type Inspection = Exclude<OpenPathResult, {kind: 'not-permitted'}>;
type InspectionCase = Readonly<{result: Inspection; pending: boolean}>;
type Counts = [Map<string, number>, Map<string, number>];
type Model = {eventPermits: Counts; directoryGrants: Counts};
type Real = {owners: readonly [object, object]; permissions: OpenPermissionStore<object>};

const paths = ['/first', '/second', '/third'] as const;
const results: readonly InspectionCase[] = [
  {result: {kind: 'described', directory: true, executable: false}, pending: false},
  {result: {kind: 'described', directory: false, executable: false}, pending: false},
  {result: {kind: 'missing'}, pending: false},
  {result: {kind: 'denied'}, pending: false},
  {result: {kind: 'unavailable'}, pending: false},
  {result: {kind: 'described', directory: true, executable: false}, pending: true},
  {result: {kind: 'described', directory: false, executable: false}, pending: true},
  {result: {kind: 'missing'}, pending: true}
];

const ownerIndex = fc.integer({min: 0, max: 1});
const pathIndex = fc.integer({min: 0, max: paths.length - 1});
const inspectionCase = fc.constantFrom(...results);

function readCount(counts: Counts, owner: number, path: string) {
  return counts[owner]?.get(path) ?? 0;
}

function addCount(counts: Counts, owner: number, path: string) {
  const current = counts[owner];
  current.set(path, readCount(counts, owner, path) + 1);
}

function takeCount(counts: Counts, owner: number, path: string) {
  const current = counts[owner];
  const count = readCount(counts, owner, path);
  if (count === 0) return false;
  if (count === 1) current.delete(path);
  else current.set(path, count - 1);
  return true;
}

function ownerAt(real: Real, index: number) {
  return real.owners[index];
}

const emptyCounts = (): Counts => [new Map<string, number>(), new Map<string, number>()];

function assertQueryState(model: Model, real: Real) {
  for (const owner of [0, 1]) {
    for (const path of paths) {
      expect(real.permissions.hasOpenPermission(ownerAt(real, owner), path)).toBe(
        readCount(model.eventPermits, owner, path) > 0
      );
    }
  }
}

function command(run: (model: Model, real: Real) => Promise<void>): fc.AsyncCommand<Model, Real> {
  return {check: () => true, run, toString: () => 'open permission transition'};
}

const permitCommands: fc.Arbitrary<fc.AsyncCommand<Model, Real>> = fc
  .tuple(ownerIndex, pathIndex)
  .map(([owner, selectedPath]) =>
    command(async (model, real) => {
      const path = paths[selectedPath];
      addCount(model.eventPermits, owner, path);
      real.permissions.permitOpen(ownerAt(real, owner), path);
      assertQueryState(model, real);
    })
  );

const inspectionCommands: fc.Arbitrary<fc.AsyncCommand<Model, Real>> = fc
  .tuple(ownerIndex, pathIndex, inspectionCase)
  .map(([owner, selectedPath, inspection]) =>
    command(async (model, real) => {
      const path = paths[selectedPath];
      const hadPermit = readCount(model.eventPermits, owner, path) > 0;
      const inspect = async () => {
        if (inspection.pending) await Promise.resolve();
        return inspection.result;
      };
      const expected = hadPermit ? inspection.result : {kind: 'not-permitted' as const};
      expect(await real.permissions.inspectOpenPath(ownerAt(real, owner), path, inspect)).toEqual(expected);
      assertQueryState(model, real);
    })
  );

const consumeCommands: fc.Arbitrary<fc.AsyncCommand<Model, Real>> = fc
  .tuple(ownerIndex, pathIndex, inspectionCase)
  .map(([owner, selectedPath, inspection]) =>
    command(async (model, real) => {
      const path = paths[selectedPath];
      const permitsBefore = readCount(model.eventPermits, owner, path);
      const hadPermit = takeCount(model.eventPermits, owner, path);
      const expected = hadPermit ? inspection.result : {kind: 'not-permitted' as const};

      if (hadPermit && inspection.pending && permitsBefore === 1) {
        const pending = Promise.withResolvers<Inspection>();
        const first = real.permissions.consumeOpenPermission(ownerAt(real, owner), path, () => pending.promise);
        expect(
          await real.permissions.inspectOpenPath(ownerAt(real, owner), path, async () => inspection.result)
        ).toEqual({kind: 'not-permitted'});
        expect(
          await real.permissions.consumeOpenPermission(ownerAt(real, owner), path, async () => inspection.result)
        ).toEqual({kind: 'not-permitted'});
        assertQueryState(model, real);
        pending.resolve(inspection.result);
        expect(await first).toEqual(expected);
      } else {
        expect(
          await real.permissions.consumeOpenPermission(ownerAt(real, owner), path, async () => {
            if (inspection.pending) await Promise.resolve();
            return inspection.result;
          })
        ).toEqual(expected);
      }

      if (hadPermit && inspection.result.kind === 'described' && inspection.result.directory) {
        addCount(model.directoryGrants, owner, path);
      }
      assertQueryState(model, real);
    })
  );

const takeDirectoryCommands: fc.Arbitrary<fc.AsyncCommand<Model, Real>> = fc
  .tuple(ownerIndex, pathIndex)
  .map(([owner, selectedPath]) =>
    command(async (model, real) => {
      const path = paths[selectedPath];
      const expected = takeCount(model.directoryGrants, owner, path);
      expect(real.permissions.takeDirectory(ownerAt(real, owner), path)).toBe(expected);
      assertQueryState(model, real);
    })
  );

const commands = fc.commands([permitCommands, inspectionCommands, consumeCommands, takeDirectoryCommands], {
  maxCommands: 60
});

test('generated permit, inspect, consume and directory-launch sequences preserve per-owner one-shot grants', async () => {
  await fc.assert(
    fc.asyncProperty(commands, (sequence) =>
      fc.asyncModelRun(
        () => ({
          model: {
            eventPermits: emptyCounts(),
            directoryGrants: emptyCounts()
          },
          real: {owners: [{}, {}] as const, permissions: createOpenPermissionStore<object>()}
        }),
        sequence
      )
    ),
    {numRuns: fastCheckRunCount()}
  );
});

test('restoring a failed directory launch grants exactly one retry to the same owner', async () => {
  const permissions = createOpenPermissionStore<object>();
  const owner = {};
  const directory = 'workspace';
  permissions.permitOpen(owner, directory);
  await permissions.consumeOpenPermission(owner, directory, async () => ({
    kind: 'described',
    directory: true,
    executable: false
  }));
  expect([permissions.takeDirectory(owner, directory), permissions.takeDirectory(owner, directory)]).toEqual([
    true,
    false
  ]);
  permissions.restoreDirectory(owner, directory);
  expect(permissions.takeDirectory({}, directory)).toBe(false);
  expect(permissions.takeDirectory(owner, 'other')).toBe(false);
  expect([permissions.takeDirectory(owner, directory), permissions.takeDirectory(owner, directory)]).toEqual([
    true,
    false
  ]);
});
