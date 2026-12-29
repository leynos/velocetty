/** @file Check parse reuse across generated physical-file identities and lookup orders. */
import {linkSync, lstatSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {expect, test} from 'bun:test';
import * as fc from 'fast-check';
import {cacheLinkedSources} from '../../scripts/boundary-source-cache';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type Lookup = {identity: number; aliasIndex: number};
type CacheScenario = {identities: number[]; hardLinkCounts: number[]; operations: Lookup[]};
type ParsedSource = {identity: number; firstPath: string};
type IdentityFixture = {pathsByIdentity: Map<number, string[]>; identityByPath: Map<string, number>};

const PROPERTY_OPTIONS = {numRuns: fastCheckRunCount(), seed: 368_001} as const;

function withTemporaryRoot(check: (root: string) => void) {
  const root = mkdtempSync(path.join(tmpdir(), 'package-boundary-cache-'));
  try {
    check(root);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

function aliasCount(hardLinkCount: number) {
  return hardLinkCount === 0 ? 3 : hardLinkCount + 1;
}

function createIdentityPaths(root: string, identity: number, hardLinkCount: number): [string, ...string[]] {
  const sourceDirectory = path.join(root, `group-${identity}`);
  const source = path.join(sourceDirectory, `source-${identity}.ts`);
  mkdirSync(path.join(sourceDirectory, 'nested'), {recursive: true});
  writeFileSync(source, `export const source${identity} = true;`, 'utf8');

  if (hardLinkCount === 0) {
    return [
      source,
      `${sourceDirectory}${path.sep}.${path.sep}${path.basename(source)}`,
      `${sourceDirectory}${path.sep}nested${path.sep}..${path.sep}${path.basename(source)}`
    ];
  }

  const paths: [string, ...string[]] = [source];
  for (let index = 0; index < hardLinkCount; index++) {
    const linkDirectory = path.join(root, `link-${identity}-${index}`);
    const linkedPath = path.join(linkDirectory, path.basename(source));
    mkdirSync(linkDirectory);
    linkSync(source, linkedPath);
    paths.push(linkedPath);
  }
  return paths;
}

function createIdentityFixture(root: string, scenario: CacheScenario): IdentityFixture {
  const pathsByIdentity = new Map<number, string[]>();
  const identityByPath = new Map<string, number>();
  const inodeKeys = new Set<string>();
  for (const [index, identity] of scenario.identities.entries()) {
    const hardLinkCount = scenario.hardLinkCounts[index] ?? 0;
    const paths = createIdentityPaths(root, identity, hardLinkCount);
    pathsByIdentity.set(identity, paths);
    paths.forEach((file) => identityByPath.set(file, identity));
    expect(new Set(paths).size).toBe(paths.length);
    expect(lstatSync(paths[0]).nlink).toBe(hardLinkCount + 1);
    const {dev, ino} = statSync(paths[0]);
    inodeKeys.add(`${dev}:${ino}`);
  }
  expect(inodeKeys.size).toBe(scenario.identities.length);
  return {pathsByIdentity, identityByPath};
}

function createCountingReader(identityByPath: Map<string, number>, parseCounts: Map<number, number>) {
  return cacheLinkedSources<ParsedSource>((file) => {
    const identity = identityByPath.get(file);
    if (identity === undefined) throw new Error(`Unexpected generated path: ${file}`);
    parseCounts.set(identity, (parseCounts.get(identity) ?? 0) + 1);
    return {identity, firstPath: file};
  });
}

function verifyLookupOrder(
  operations: Lookup[],
  pathsByIdentity: Map<number, string[]>,
  read: (file: string) => ParsedSource
) {
  const firstResults = new Map<number, ParsedSource>();
  for (const {identity, aliasIndex} of operations) {
    const file = pathsByIdentity.get(identity)?.[aliasIndex];
    if (!file) throw new Error(`Missing alias ${aliasIndex} for identity ${identity}`);
    const result = read(file);
    expect(result.identity).toBe(identity);
    const first = firstResults.get(identity);
    if (first) expect(result).toBe(first);
    else firstResults.set(identity, result);
  }
  return firstResults;
}

function verifyCacheScenario(scenario: CacheScenario) {
  withTemporaryRoot((root) => {
    const {pathsByIdentity, identityByPath} = createIdentityFixture(root, scenario);
    const parseCounts = new Map<number, number>();
    const read = createCountingReader(identityByPath, parseCounts);
    const firstResults = verifyLookupOrder(scenario.operations, pathsByIdentity, read);

    expect(firstResults.size).toBe(scenario.identities.length);
    expect(parseCounts.size).toBe(scenario.identities.length);
    for (const identity of scenario.identities) expect(parseCounts.get(identity)).toBe(1);
  });
}

const cacheScenario: fc.Arbitrary<CacheScenario> = fc
  .uniqueArray(fc.nat({max: 1_000_000}), {minLength: 2, maxLength: 5})
  .chain((identities) =>
    fc
      .tuple(
        fc.integer({min: 1, max: 3}),
        fc.array(fc.integer({min: 0, max: 3}), {
          minLength: identities.length - 2,
          maxLength: identities.length - 2
        })
      )
      .chain(([linkedCount, additionalCounts]) => {
        const hardLinkCounts = [0, linkedCount, ...additionalCounts];
        const lookups = identities.flatMap((identity, groupIndex) =>
          Array.from({length: aliasCount(hardLinkCounts[groupIndex] ?? 0)}, (_, aliasIndex) => ({
            identity,
            aliasIndex
          }))
        );
        const randomRequests = fc.array(fc.constantFrom(...lookups), {maxLength: lookups.length * 2});
        const completeOrder = fc.shuffledSubarray(lookups, {
          minLength: lookups.length,
          maxLength: lookups.length
        });
        return fc.tuple(randomRequests, completeOrder).map(([prefix, permutation]) => ({
          identities,
          hardLinkCounts,
          operations: [...prefix, ...permutation]
        }));
      })
  );

test('each generated identity parses once across hard-link and single-link aliases', () => {
  fc.assert(fc.property(cacheScenario, verifyCacheScenario), PROPERTY_OPTIONS);
});

const sourceExtension = fc.constantFrom('.ts', '.tsx', '.mts', '.cts');
const extensionPair = fc.tuple(sourceExtension, sourceExtension).filter(([first, second]) => first !== second);

test('generated conflicting hard-link extensions are rejected in either lookup order', () => {
  fc.assert(
    fc.property(fc.nat({max: 1_000_000}), extensionPair, fc.boolean(), (identity, extensions, reverse) => {
      withTemporaryRoot((root) => {
        const [firstExtension, secondExtension] = extensions;
        const source = path.join(root, `source-${identity}${firstExtension}`);
        const alias = path.join(root, `alias-${identity}${secondExtension}`);
        writeFileSync(source, 'export {};', 'utf8');
        linkSync(source, alias);
        expect(statSync(source).nlink).toBe(2);

        const firstPath = reverse ? alias : source;
        const conflictingPath = reverse ? source : alias;
        const parsed: string[] = [];
        const read = cacheLinkedSources((file) => {
          parsed.push(file);
          return file;
        });

        expect(read(firstPath)).toBe(firstPath);
        expect(() => read(conflictingPath)).toThrow('Conflicting hard-link source extensions');
        expect(parsed).toEqual([firstPath]);
      });
    }),
    PROPERTY_OPTIONS
  );
});
