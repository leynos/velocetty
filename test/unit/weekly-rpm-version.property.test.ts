/** @file Check the ordering of dated RPM prereleases over all four-digit Monday years. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {weeklyRpmVersion} from '../../bin/package-linux/weekly-version';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const options = {numRuns: fastCheckRunCount(), seed: 339_420};
const weekMs = 7 * 24 * 60 * 60 * 1000;
const first = Date.parse('0001-01-01T00:00:00Z');
const last = Date.parse('9999-12-27T00:00:00Z');
const monday = fc
  .integer({min: 0, max: (last - first) / weekMs})
  .map((week) => new Date(first + week * weekMs).toISOString().slice(0, 10));
const dates = fc.uniqueArray(monday, {minLength: 2, maxLength: 2}).map((days) => days.toSorted());
const numericPart = fc.nat().map(String);
const identifier = fc.oneof(numericPart, fc.stringMatching(/^[0-9]{0,3}[A-Za-z-][A-Za-z0-9-]{0,10}$/));
const baseVersion = fc.record({
  stable: fc.tuple(numericPart, numericPart, numericPart).map((parts) => parts.join('.')),
  prerelease: fc.array(identifier, {maxLength: 5}).map((parts) => parts.join('.'))
});
const releaseInputs = fc.record({base: baseVersion, dates});

type ReleaseInput = Readonly<{base: {stable: string; prerelease: string}; dates: readonly string[]}>;

function weeklyPair({base: {stable, prerelease}, dates: [early, late]}: ReleaseInput) {
  const base = prerelease ? `${stable}-${prerelease}` : stable;
  return {
    stable,
    early,
    late,
    earlier: weeklyRpmVersion(base, `weekly-${early}`),
    later: weeklyRpmVersion(base, `weekly-${late}`)
  };
}

// Only compare this package's grammar. The numeric core is common, RPM sorts
// tilde before the end of the version, and the remaining segment is numeric.
function rpmRank(version: string, stable: string) {
  if (version === stable) return Number.POSITIVE_INFINITY;
  const match = /^(\d+\.\d+\.\d+)~weekly\.(\d{8})$/.exec(version);
  if (!match || match[1] !== stable) throw new Error(`Unexpected weekly RPM version ${version}`);
  return Number(match[2]);
}

test('weekly RPMs follow Monday order below their stable version, with or without prerelease identifiers', () => {
  fc.assert(
    fc.property(releaseInputs, (input) => {
      const {stable, early, late, earlier, later} = weeklyPair(input);
      const left = rpmRank(earlier, stable);
      const right = rpmRank(later, stable);
      expect(left).toBe(Number(early.replaceAll('-', '')));
      expect(right).toBe(Number(late.replaceAll('-', '')));
      expect(left).toBeLessThan(right);
      expect(right).toBeLessThan(rpmRank(stable, stable));
    }),
    options
  );
});

// Keep the portable property above on every platform. When RPM is available,
// ask its own comparator to check the same generated cases in one process.
// Versions travel over stdin as data, never as part of the Lua macro.
const rpm = Bun.which('rpm');
test.skipIf(!rpm)('native RPM confirms the Monday and stable ordering', () => {
  const cases = fc.sample(releaseInputs, options).map((input) => weeklyPair(input));
  const input = cases.map(({earlier, later, stable}) => `${earlier} ${later} ${stable}\n`).join('');
  const compare = `%{lua:
    for line in io.lines() do
      local a,b,c = line:match("^(%S+) (%S+) (%S+)$")
      print(rpm.vercmp(a,b) < 0 and rpm.vercmp(b,c) < 0 and "1" or "0")
    end
  }`;
  const result = Bun.spawnSync([rpm ?? 'rpm', '--eval', compare], {stdin: Buffer.from(input)});
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString().trim()).toBe('1'.repeat(cases.length));
});
