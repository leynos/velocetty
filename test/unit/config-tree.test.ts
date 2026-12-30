/** @file KB-PATH-1: exhaustive invariants for Velocetty configuration-tree resolution. */
import {describe, expect, test} from 'bun:test';

import {resolveConfigLocations} from '../../app/config/config-tree';
import {
  buildConfigTreeCase,
  buildConfigTreeCases,
  type ConfigLocationInput,
  type ConfigTreeCase,
  platformFixture,
  platformPath
} from '../testUtils/config-tree-domain';

type ExpectedConfig = {
  readonly exists: boolean;
  readonly path: string;
  readonly tree: 'development' | 'hyper' | 'velocetty';
};

const configFileName = 'config.json5';
const legacyConfigFileName = 'hyper.json';
const keybindingsFileName = 'keybindings.json5';

/** No candidate exists: the state a fresh install starts from. */
const NO_FLAGS = {
  developmentConfig: false,
  developmentLegacy: false,
  hyperConfig: false,
  hyperLegacy: false,
  velocettyConfig: false
} as const;

/** States the expected active config on platforms supporting migration from Hyper. */
const expectedMigratingConfig = (testCase: ConfigTreeCase): ExpectedConfig => {
  const paths = platformPath(testCase.platform);
  const development = testCase.developmentEnabled;
  const developmentDirectory = testCase.developmentDirectory;

  if (development && testCase.flags.developmentConfig) {
    return {
      path: paths.join(developmentDirectory, configFileName),
      tree: 'development',
      exists: true
    };
  }

  if (development && testCase.flags.developmentLegacy) {
    return {
      path: paths.join(developmentDirectory, legacyConfigFileName),
      tree: 'development',
      exists: true
    };
  }

  if (testCase.flags.velocettyConfig) {
    return {
      path: paths.join(testCase.velocettyDirectory, configFileName),
      tree: 'velocetty',
      exists: true
    };
  }

  if (testCase.flags.hyperConfig) {
    return {
      path: paths.join(testCase.hyperDirectory, configFileName),
      tree: 'hyper',
      exists: true
    };
  }

  if (testCase.flags.hyperLegacy) {
    return {
      path: paths.join(testCase.hyperDirectory, legacyConfigFileName),
      tree: 'hyper',
      exists: true
    };
  }

  return {
    path: paths.join(testCase.velocettyDirectory, configFileName),
    tree: 'velocetty',
    exists: false
  };
};

/** States the expected keybindings path independently of the implementation. */
const expectedKeybindingsPath = (testCase: ConfigTreeCase, active: ExpectedConfig): string => {
  const paths = platformPath(testCase.platform);
  return active.tree === 'development'
    ? paths.join(testCase.developmentDirectory, keybindingsFileName)
    : paths.join(testCase.velocettyDirectory, keybindingsFileName);
};

/**
 * States the lower-priority `config.json5` files the active one hides.
 *
 * Legacy `hyper.json` files are excluded: the notice names configuration files
 * shadowed by the new tree, and Hyper-to-`hyper.json` fallback is unchanged.
 */
const expectedShadowed = (testCase: ConfigTreeCase, active: ExpectedConfig): string[] => {
  const paths = platformPath(testCase.platform);
  if (testCase.platform === 'win32') return [];
  const candidates: string[] = [];

  if (testCase.developmentEnabled && testCase.flags.velocettyConfig) {
    candidates.push(paths.join(testCase.velocettyDirectory, configFileName));
  }

  if (testCase.flags.hyperConfig) {
    candidates.push(paths.join(testCase.hyperDirectory, configFileName));
  }

  return candidates.filter(
    (candidate) => candidate !== active.path && !testCase.input.sameFile(candidate, active.path)
  );
};

/**
 * Reports whether `candidate` lies strictly beneath `directory`, so a path equal
 * to the directory is not counted as inside it.
 */
const isInside = (platform: NodeJS.Platform, candidate: string, directory: string): boolean => {
  const paths = platformPath(platform);
  const relative = paths.relative(directory, candidate);
  return relative !== '' && !relative.startsWith('..') && !paths.isAbsolute(relative);
};

const cases = buildConfigTreeCases();

/** The invariants that must each hold somewhere, so no assertion is vacuous. */
type InvariantCounts = {
  creation: number;
  developmentActive: number;
  hyperCompatibility: number;
  shadowed: number;
};

/** One resolved case paired with the independent oracle for the same case. */
type CaseEvaluation = {
  readonly active: ExpectedConfig;
  readonly keybindingsPath: string;
  readonly result: ReturnType<typeof resolveConfigLocations>;
  readonly shadowed: string[];
  readonly testCase: ConfigTreeCase;
};

/** Trees that satisfy the Hyper-compatibility fallback. */
const LEGACY_TREES: ReadonlySet<string> = new Set(['development', 'hyper']);

/** Only Linux and macOS retain the Hyper fallback. */
const isOracleCase = (testCase: ConfigTreeCase): boolean =>
  testCase.platform !== 'win32' && !testCase.flags.velocettyConfig && testCase.oracleExists;

/** Compares the active-config fields as one value rather than an `||` chain. */
const activeSignature = (config: {readonly exists: boolean; readonly path: string; readonly tree: string}): string =>
  JSON.stringify([config.path, config.tree, config.exists]);

const evaluateCase = (testCase: ConfigTreeCase): CaseEvaluation => {
  const active: ExpectedConfig =
    testCase.platform === 'win32'
      ? {
          path: platformPath('win32').join(testCase.velocettyDirectory, configFileName),
          tree: 'velocetty',
          exists: testCase.flags.velocettyConfig
        }
      : expectedMigratingConfig(testCase);
  return {
    active,
    keybindingsPath: expectedKeybindingsPath(testCase, active),
    result: resolveConfigLocations(testCase.input),
    shadowed: expectedShadowed(testCase, active),
    testCase
  };
};

/** Returns a labelled description of the Velocetty-directory mismatch, or nothing when it matches. */
const directoryViolation = ({result, testCase}: CaseEvaluation): string | undefined =>
  result.velocettyDirectory === testCase.velocettyDirectory
    ? undefined
    : `${testCase.label}: velocettyDirectory ${result.velocettyDirectory}`;

/** Returns a labelled description of the active-config mismatch, or nothing when it matches. */
const activeViolation = ({active, result, testCase}: CaseEvaluation): string | undefined =>
  activeSignature(result.config) === activeSignature(active)
    ? undefined
    : `${testCase.label}: active ${result.config.path} (${result.config.tree}, exists=${result.config.exists}); ` +
      `expected ${active.path} (${active.tree}, exists=${active.exists})`;

/** Returns a labelled description of the keybindings-path mismatch, or nothing when it matches. */
const keybindingsViolation = ({keybindingsPath, result, testCase}: CaseEvaluation): string | undefined =>
  result.keybindingsPath === keybindingsPath
    ? undefined
    : `${testCase.label}: keybindings ${result.keybindingsPath}; expected ${keybindingsPath}`;

/** Returns a labelled description of the shadowed-file-set mismatch, or nothing when it matches. */
const shadowedViolation = ({result, shadowed, testCase}: CaseEvaluation): string | undefined =>
  JSON.stringify(result.shadowed) === JSON.stringify(shadowed)
    ? undefined
    : `${testCase.label}: shadowed ${JSON.stringify(result.shadowed)}; expected ${JSON.stringify(shadowed)}`;

/**
 * Inspection: every enumerated case answers from a present/absent probe, so
 * none of them may claim the active path was unreadable.
 */
const inspectionViolation = ({result, testCase}: CaseEvaluation): string | undefined =>
  result.config.inspection === 'ok' ? undefined : `${testCase.label}: reported inspection ${result.config.inspection}`;

/**
 * Creation: an active path that does not exist is always the Velocetty
 * creation path, so a fresh install never writes under the Hyper name.
 */
const creationViolation = ({active, testCase}: CaseEvaluation): string | undefined => {
  if (active.exists) {
    return undefined;
  }
  if (isInside(testCase.platform, active.path, testCase.velocettyDirectory)) {
    return undefined;
  }
  return `${testCase.label}: creation path ${active.path} lies outside the Velocetty tree`;
};

/** Legacy safety: nothing the caller may create lies in the Hyper tree. */
const legacySafetyViolation = ({result, testCase}: CaseEvaluation): string | undefined =>
  isInside(testCase.platform, result.keybindingsPath, testCase.hyperDirectory)
    ? `${testCase.label}: keybindings path ${result.keybindingsPath} lies in the Hyper tree`
    : undefined;

/** True when the resolved config disagrees with the independent oracle for the case. */
const oracleMismatch = ({result, testCase}: CaseEvaluation): boolean =>
  result.config.path !== testCase.oraclePath || !result.config.exists;

/** Hyper compatibility: the oracle names the path, and its tree is a legacy one. */
const oracleViolations = (evaluation: CaseEvaluation): string[] => {
  if (!isOracleCase(evaluation.testCase)) {
    return [];
  }
  const {result, testCase} = evaluation;
  const violations: string[] = [];
  if (oracleMismatch(evaluation)) {
    violations.push(
      `${testCase.label}: oracle ${testCase.oraclePath}; got ${result.config.path} (exists=${result.config.exists})`
    );
  }
  if (!LEGACY_TREES.has(result.config.tree)) {
    violations.push(`${testCase.label}: oracle case reported tree ${result.config.tree}`);
  }
  return violations;
};

/**
 * Collects every invariant a single generated case breaks.
 *
 * @param evaluation - One resolved case and the inputs it was built from.
 * @returns One message per broken invariant, empty when the case is sound.
 */
const caseViolations = (evaluation: CaseEvaluation): string[] => {
  const direct = [
    directoryViolation(evaluation),
    activeViolation(evaluation),
    keybindingsViolation(evaluation),
    shadowedViolation(evaluation),
    inspectionViolation(evaluation),
    creationViolation(evaluation),
    legacySafetyViolation(evaluation)
  ].filter((violation): violation is string => violation !== undefined);
  return [...direct, ...oracleViolations(evaluation)];
};

/** Counts how often each antecedent holds, so the test can refuse vacuity. */
const countInvariants = (evaluation: CaseEvaluation, counts: InvariantCounts): void => {
  if (!evaluation.active.exists) {
    counts.creation += 1;
  }
  if (evaluation.active.tree === 'development') {
    counts.developmentActive += 1;
  }
  if (evaluation.shadowed.length > 0) {
    counts.shadowed += 1;
  }
  if (isOracleCase(evaluation.testCase)) {
    counts.hyperCompatibility += 1;
  }
};

describe('KB-PATH-1 configuration tree resolution', () => {
  test('enumerates exactly 768 cases', () => {
    expect(cases).toHaveLength(768);
  });

  test('holds every invariant over the whole domain', () => {
    const violations: string[] = [];
    const invariantCounts: InvariantCounts = {
      creation: 0,
      developmentActive: 0,
      hyperCompatibility: 0,
      shadowed: 0
    };

    for (const testCase of cases) {
      const evaluation = evaluateCase(testCase);
      violations.push(...caseViolations(evaluation));
      countInvariants(evaluation, invariantCounts);
    }

    expect(violations).toEqual([]);

    // Non-vacuity: every antecedent above must hold somewhere, or the
    // corresponding assertion could never fail.
    expect(invariantCounts.creation).toBeGreaterThan(0);
    expect(invariantCounts.developmentActive).toBeGreaterThan(0);
    expect(invariantCounts.shadowed).toBeGreaterThan(0);
    expect(invariantCounts.hyperCompatibility).toBeGreaterThan(0);
  });

  test('exercises Hyper compatibility on both platforms that support it', () => {
    const platformsWithOracleCases = new Set(
      cases.filter((entry) => isOracleCase(entry)).map((testCase) => testCase.platform)
    );

    expect([...platformsWithOracleCases].toSorted()).toEqual(['darwin', 'linux']);
  });

  test('does not report a shadowed copy when the Velocetty tree is a symlink to the Hyper tree', () => {
    const fixture = platformFixture('linux');
    const testCase = buildConfigTreeCase(fixture, 'unset', false, {
      ...NO_FLAGS,
      velocettyConfig: true,
      hyperConfig: true
    });
    const symlinked: ConfigLocationInput = {...testCase.input, sameFile: () => true};

    const result = resolveConfigLocations(symlinked);

    expect(result.config.tree).toBe('velocetty');
    expect(result.shadowed).toEqual([]);
  });

  test('treats a broken Hyper symlink as present and creates nothing', () => {
    const fixture = platformFixture('linux');
    const testCase = buildConfigTreeCase(fixture, 'unset', false, {...NO_FLAGS, hyperConfig: true});
    const brokenLink = platformPath('linux').join(testCase.hyperDirectory, configFileName);

    const result = resolveConfigLocations({
      ...testCase.input,
      /** Reports a broken symlink for the fixture path and absence for everything else. */
      probe: (candidate) => (candidate === brokenLink ? 'broken-link' : 'absent')
    });

    expect(result.config).toMatchObject({path: brokenLink, tree: 'hyper', exists: true});
    expect(isInside('linux', result.keybindingsPath, testCase.hyperDirectory)).toBe(false);
  });

  test('reports an unreadable active config without treating it as absent', () => {
    const fixture = platformFixture('linux');
    const testCase = buildConfigTreeCase(fixture, 'unset', false, NO_FLAGS);
    const velocettyConfig = platformPath('linux').join(testCase.velocettyDirectory, configFileName);

    const result = resolveConfigLocations({
      ...testCase.input,
      probe: (candidate) => (candidate === velocettyConfig ? 'inaccessible' : 'absent')
    });

    // The path is still the one the user meant, so it is reported rather than
    // replaced by the creation path; `exists` stays false because presence was
    // never established.
    expect(result.config).toEqual({
      exists: false,
      inspection: 'inaccessible',
      path: velocettyConfig,
      tree: 'velocetty'
    });
    expect(result.shadowed).toEqual([]);
  });

  test('keeps an unreadable priority file ahead of a readable lower-priority copy', () => {
    const fixture = platformFixture('linux');
    const testCase = buildConfigTreeCase(fixture, 'unset', false, {...NO_FLAGS, hyperConfig: true});
    const velocettyConfig = platformPath('linux').join(testCase.velocettyDirectory, configFileName);
    const hyperConfig = platformPath('linux').join(testCase.hyperDirectory, configFileName);

    const result = resolveConfigLocations({
      ...testCase.input,
      probe: (candidate) => {
        if (candidate === velocettyConfig) {
          return 'inaccessible';
        }
        return candidate === hyperConfig ? 'present' : 'absent';
      }
    });

    // Falling through to the Hyper copy would change which configuration the
    // user gets, and reporting the Hyper copy as ignored would assert a
    // precedence the resolver could not establish.
    expect(result.config).toMatchObject({inspection: 'inaccessible', path: velocettyConfig, tree: 'velocetty'});
    expect(result.shadowed).toEqual([]);
  });
});
