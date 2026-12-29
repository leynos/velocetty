/**
 * @file Boundedly compare Dafny keybinding decisions with their TypeScript
 * counterparts. It complements the proof with codec-parsed smoke examples and
 * one seeded fast-check batch; neither proves the representation mapping nor
 * covers every keymap. The script encodes UTF-16 code units as ASCII hex before
 * building Dafny expectations, snapshots policy inputs before calls, and runs
 * once from `make prove` after `bin/prove.sh`. It uses
 * `app/config/keybindings-codec.ts`, `app/config/keybindings-policy.ts`, and
 * generated `app/config/keybindings-policy.dfy.gen`.
 *
 * Run with `bun bin/check-keymap-model.ts` after proof freshness checks.
 */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import fc from 'fast-check';
import {parseKeybindingsText} from '../app/config/keybindings-codec';
import {
  activeKeymaps,
  decideBootstrap,
  emptyUserKeymaps,
  observeKeybindings,
  type KeybindingsObservation,
  type KeybindingsState,
  type LegacyKeymapsSource,
  type UserKeymaps
} from '../app/config/keybindings-policy';
import {KEYBINDINGS_PROPERTY_SEED, keymapsArb, replayHistoryArb} from '../test/testUtils/keybindings-arbitraries';

const outputDirectory = 'dist/keymap-model';
const sourceLabel = 'keymap-model input';
const generatedBatchArb = fc.array(fc.tuple(keymapsArb, replayHistoryArb), {minLength: 24, maxLength: 24});

type ModelExpression = {readonly source: string};
type ModelChecks = {readonly expressions: ModelExpression[]};
type TextInput = {readonly text: string};
type Utf16Input = {readonly value: string};

function encodeUtf16({value}: Utf16Input): string {
  let encoded = 'u';
  for (let index = 0; index < value.length; index += 1) {
    // Dafny sees ASCII hex, while each UTF-16 code unit keeps lone surrogates distinct.
    // oxlint-disable-next-line unicorn/prefer-code-point
    encoded += value.charCodeAt(index).toString(16).padStart(4, '0');
  }
  return encoded;
}

function renderMap(value: UserKeymaps): string {
  const entries = Object.entries(value).map(([id, binding]) => {
    const encodedId = JSON.stringify(encodeUtf16({value: id}));
    if (Array.isArray(binding)) {
      const shortcuts = binding.map((shortcut) => encodeUtf16({value: shortcut}));
      return `${encodedId} := Many(${JSON.stringify(shortcuts)})`;
    }
    return `${encodedId} := Single(${JSON.stringify(encodeUtf16({value: binding}))})`;
  });
  if (entries.length === 0) return 'emptyUserKeymaps()';
  return `map[${entries.join(', ')}]`;
}

function renderState(value: UserKeymaps | null): string {
  return value === null ? 'KeybindingsState(None)' : `KeybindingsState(Some(${renderMap(value)}))`;
}

function renderObservation(observation: KeybindingsObservation): string {
  if (observation.kind === 'valid') return `valid(${renderMap(observation.keymaps)})`;
  return `KeybindingsObservation.${observation.kind}`;
}

function renderLegacy(legacy: LegacyKeymapsSource): string {
  if (legacy.kind === 'parsed-keymaps') return `parsed_keymaps(${renderMap(legacy.keymaps)})`;
  return legacy.kind.replaceAll('-', '_');
}

function addExpectation(checks: ModelChecks, {source}: ModelExpression): void {
  checks.expressions.push({source});
}

function parseKeymapText({text}: TextInput): UserKeymaps {
  const outcome = parseKeybindingsText(text, sourceLabel);
  if (outcome.kind !== 'ok') {
    throw new Error(`Expected a valid keymap from the production parser: ${JSON.stringify(outcome)}`);
  }
  return outcome.keymaps;
}

function parseKeymap(value: UserKeymaps): UserKeymaps {
  const text = JSON.stringify(value);
  assert.ok(text, 'A keymap serializes to JSON text');
  const parsed = parseKeymapText({text});
  assert.deepStrictEqual(parsed, snapshotKeymaps(value), 'The production parser preserves generated keymaps');
  return parsed;
}

function snapshotKeymaps(value: UserKeymaps): UserKeymaps {
  return Object.fromEntries(
    Object.entries(value).map(([id, binding]) => [id, Array.isArray(binding) ? [...binding] : binding])
  );
}

function snapshotObservation(observation: KeybindingsObservation): KeybindingsObservation {
  if (observation.kind !== 'valid') return observation;
  return {kind: 'valid', keymaps: snapshotKeymaps(observation.keymaps)};
}

function checkReplay(checks: ModelChecks, history: readonly KeybindingsObservation[]): void {
  let state: KeybindingsState = {lastAccepted: null};
  for (const observation of history) {
    const inputState = {lastAccepted: state.lastAccepted === null ? null : snapshotKeymaps(state.lastAccepted)};
    const inputObservation = snapshotObservation(observation);
    const call = `observeKeybindings(${renderState(inputState.lastAccepted)}, ${renderObservation(inputObservation)})`;
    const result = observeKeybindings(state, observation);

    assert.deepStrictEqual(state, inputState, 'Replay must not mutate its prior state payload');
    if (observation.kind === 'valid' && inputObservation.kind === 'valid') {
      assert.deepStrictEqual(observation.keymaps, inputObservation.keymaps, 'Replay must not mutate its observation');
    }

    addExpectation(checks, {
      source: `${call} == ObservationResult(${renderState(result.state.lastAccepted)}, "${result.status}", ${result.usedLastKnownGood})`
    });
    addExpectation(checks, {source: `activeKeymaps(${call}.state) == ${renderMap(activeKeymaps(result.state))}`});
    state = result.state;
  }
}

function checkSeed(checks: ModelChecks, legacy: LegacyKeymapsSource): void {
  for (const file of ['missing', 'present', 'unreadable'] as const) {
    const savedLegacy =
      legacy.kind === 'parsed-keymaps'
        ? {kind: 'parsed-keymaps' as const, keymaps: snapshotKeymaps(legacy.keymaps)}
        : legacy;
    const result = decideBootstrap({file, legacy});
    assert.deepStrictEqual(legacy, savedLegacy, 'Bootstrap must not mutate its legacy keymaps');
    const decision = result.kind === 'seed' ? `seed(${renderMap(result.keymaps)})` : result.kind.replaceAll('-', '_');
    addExpectation(checks, {
      source: `decideBootstrap(BootstrapInput(BootstrapFileState.${file}, ${renderLegacy(savedLegacy)})) == ${decision}`
    });
  }
}

function smokeMaps(): UserKeymaps[] {
  return [
    parseKeymapText({text: '{}'}),
    parseKeymapText({text: "{'copy': 'ctrl+c', 'paste': ['ctrl+v', 'shift+insert']}"}),
    parseKeymapText({text: "{'paste': ['ctrl+v', 'shift+insert'], 'copy': 'ctrl+c'}"}),
    parseKeymapText({text: "{'copy': 'ctrl+c', 'paste': ['shift+insert', 'ctrl+v']}"}),
    parseKeymapText({text: "{'copy': ['ctrl+c'] }"}),
    parseKeymapText({text: "{'copy': 'ctrl+c'}"}),
    parseKeymapText({text: "{'copy': []}"}),
    parseKeymapText({text: "{'__proto__': 'ctrl+p', constructor: 'ctrl+c'}"})
  ];
}

function smokeMapAt(maps: readonly UserKeymaps[], index: number): UserKeymaps {
  const map = maps.at(index);
  if (map === undefined) throw new Error(`Missing smoke map at index ${index}`);
  return map;
}

function checkSmokeMapRelations(checks: ModelChecks, maps: readonly UserKeymaps[]): void {
  const ordered = smokeMapAt(maps, 1);
  const reordered = smokeMapAt(maps, 2);
  const reversed = smokeMapAt(maps, 3);
  const singleton = smokeMapAt(maps, 4);
  const scalar = smokeMapAt(maps, 5);
  const prototypeNamed = smokeMapAt(maps, 7);
  assert.equal(Object.getPrototypeOf(prototypeNamed), Object.prototype);
  assert.equal(Object.hasOwn(prototypeNamed, '__proto__'), true);
  addExpectation(checks, {source: `${renderMap(ordered)} == ${renderMap(reordered)}`});
  addExpectation(checks, {source: `${renderMap(ordered)} != ${renderMap(reversed)}`});
  addExpectation(checks, {source: `${renderMap(singleton)} != ${renderMap(scalar)}`});
}

function checkFreshEmptyMaps(checks: ModelChecks): void {
  const first = emptyUserKeymaps();
  const second = emptyUserKeymaps();
  assert.notStrictEqual(first, second, 'The TypeScript constructor must return fresh objects');
  for (const empty of [first, second]) {
    addExpectation(checks, {source: `${renderMap(empty)} == emptyUserKeymaps()`});
  }
}

function checkRejectedInputs(): void {
  for (const invalid of [{copy: 1}, {copy: ['']}, {' ': 'ctrl+c'}]) {
    const text = JSON.stringify(invalid);
    assert.ok(text);
    assert.equal(parseKeybindingsText(text, sourceLabel).kind, 'invalid');
  }
}

function checkSmokeReplayAndSeedCases(checks: ModelChecks, maps: readonly UserKeymaps[]): void {
  for (const value of maps) {
    const reversedEntries = Object.fromEntries(Object.entries(value).toReversed());
    addExpectation(checks, {source: `${renderMap(value)} == ${renderMap(reversedEntries)}`});
    checkReplay(checks, [{kind: 'valid', keymaps: value}, {kind: 'missing'}, {kind: 'invalid'}, {kind: 'unreadable'}]);
    checkSeed(checks, {kind: 'parsed-keymaps', keymaps: value});
  }
}

function checkOtherSeedCases(checks: ModelChecks): void {
  for (const kind of ['parsed-empty', 'parsed-invalid', 'freshly-created', 'fell-back'] as const) {
    checkSeed(checks, {kind});
  }
}

function checkSmokeCases(checks: ModelChecks): void {
  const maps = smokeMaps();
  checkSmokeMapRelations(checks, maps);
  checkFreshEmptyMaps(checks);
  checkRejectedInputs();
  // A failed first read must leave the initial state without an accepted map.
  checkReplay(checks, [{kind: 'invalid'}]);
  checkReplay(checks, [{kind: 'unreadable'}]);
  checkSmokeReplayAndSeedCases(checks, maps);
  checkOtherSeedCases(checks);
}

function checkGeneratedCases(
  checks: ModelChecks,
  cases: readonly (readonly [UserKeymaps, KeybindingsObservation[]])[]
): void {
  for (const [generatedKeymaps, generatedHistory] of cases) {
    const keymaps = parseKeymap(generatedKeymaps);
    const history = generatedHistory.map((observation) =>
      observation.kind === 'valid' ? {kind: 'valid' as const, keymaps: parseKeymap(observation.keymaps)} : observation
    );
    const replay = [{kind: 'valid' as const, keymaps}, ...history];
    const reversed = Object.fromEntries(Object.entries(keymaps).toReversed());
    addExpectation(checks, {source: `${renderMap(keymaps)} == ${renderMap(reversed)}`});
    checkReplay(checks, replay);
    checkSeed(checks, {kind: 'parsed-keymaps', keymaps});
  }
}

function runModel(checks: ModelChecks): void {
  const model = readFileSync('app/config/keybindings-policy.dfy.gen', 'utf8');
  const abstract = ['function {:axiom} emptyUserKeymaps(): UserKeymaps', '', 'type UserKeymaps(==)'].join('\n');
  assert.ok(model.includes(abstract), 'Review the changed model boundary');
  const concrete = [
    'datatype Binding = Single(shortcut: string) | Many(shortcuts: seq<string>)',
    'type UserKeymaps = map<string, Binding>',
    'function emptyUserKeymaps(): UserKeymaps { map[] }'
  ].join('\n');
  mkdirSync(outputDirectory, {recursive: true});
  const expectations = checks.expressions.map(({source}, index) => `  expect ${source}, "keymap comparison ${index}";`);
  const program = [model.replace(abstract, concrete), 'method Main() {', ...expectations, '}'].join('\n');
  writeFileSync(`${outputDirectory}/Comparison.dfy`, program);
  execFileSync('dafny', ['run', '--target:py', '--no-verify', 'Comparison.dfy'], {
    cwd: outputDirectory,
    stdio: 'inherit'
  });
}

let comparisonCount = 0;
fc.assert(
  fc.property(generatedBatchArb, (generatedCases) => {
    const checks: ModelChecks = {expressions: []};
    checkSmokeCases(checks);
    checkGeneratedCases(checks, generatedCases);
    runModel(checks);
    comparisonCount = checks.expressions.length;
    return true;
  }),
  {numRuns: 1, seed: KEYBINDINGS_PROPERTY_SEED}
);
console.log(`Checked ${comparisonCount} keymap model comparisons, including one seeded fast-check batch.`);
