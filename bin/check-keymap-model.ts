/** @file Exercise the generated Dafny keybinding decisions on concrete codec values.
 * Run with `bun bin/check-keymap-model.ts` after proof freshness checks.
 */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {keybindingsSchema} from '../app/config/keybindings-codec';
import {
  activeKeymaps,
  decideBootstrap,
  emptyUserKeymaps,
  observeKeybindings,
  type KeybindingsObservation,
  type LegacyKeymapsSource,
  type UserKeymaps
} from '../app/config/keybindings-policy';

// The corpus contains only fixed ASCII strings, shared by JSON and Dafny.
const renderMap = (value: UserKeymaps) => {
  const entries = Object.entries(value).map(([id, binding]) => {
    const bindingTag = Array.isArray(binding) ? 'Many' : 'Single';
    return `${JSON.stringify(id)} := ${bindingTag}(${JSON.stringify(binding)})`;
  });
  return `map[${entries.join(', ')}]`;
};
const renderState = (value: UserKeymaps | null) =>
  value === null ? 'KeybindingsState(None)' : `KeybindingsState(Some(${renderMap(value)}))`;

const maps = [
  {},
  {copy: 'ctrl+c', paste: ['ctrl+v', 'shift+insert']},
  {paste: ['ctrl+v', 'shift+insert'], copy: 'ctrl+c'},
  {copy: 'ctrl+c', paste: ['shift+insert', 'ctrl+v']},
  {copy: ['ctrl+c']},
  {copy: 'ctrl+c'},
  {copy: []}
].map((value) => keybindingsSchema.parse(value));

const checks: string[] = [];
const check = (expression: string) => {
  checks.push(`  expect ${expression}, "keymap comparison ${checks.length}";`);
};

const checkReplay = (value: UserKeymaps, observation: KeybindingsObservation) => {
  const term =
    observation.kind === 'valid'
      ? `valid(${renderMap(observation.keymaps)})`
      : `KeybindingsObservation.${observation.kind}`;
  for (const lastAccepted of [null, value]) {
    const result = observeKeybindings({lastAccepted}, observation);
    const call = `observeKeybindings(${renderState(lastAccepted)}, ${term})`;
    check(
      `${call} == ObservationResult(${renderState(result.state.lastAccepted)}, "${result.status}", ${result.usedLastKnownGood})`
    );
    check(`activeKeymaps(${call}.state) == ${renderMap(activeKeymaps(result.state))}`);
  }
};

const checkSeed = (legacy: LegacyKeymapsSource) => {
  const term =
    legacy.kind === 'parsed-keymaps'
      ? `parsed_keymaps(${renderMap(legacy.keymaps)})`
      : legacy.kind.replaceAll('-', '_');
  for (const file of ['missing', 'present', 'unreadable'] as const) {
    const result = decideBootstrap({file, legacy});
    const decision = result.kind === 'seed' ? `seed(${renderMap(result.keymaps)})` : result.kind.replaceAll('-', '_');
    check(`decideBootstrap(BootstrapInput(BootstrapFileState.${file}, ${term})) == ${decision}`);
  }
};

const [, ordered, reordered, reversed, singleton, scalar] = maps;
check(`${renderMap(ordered)} == ${renderMap(reordered)}`);
check(`${renderMap(ordered)} != ${renderMap(reversed)}`);
check(`${renderMap(singleton)} != ${renderMap(scalar)}`);
const first = emptyUserKeymaps();
const second = emptyUserKeymaps();
assert.notStrictEqual(first, second);
for (const empty of [first, second]) check(`${renderMap(empty)} == emptyUserKeymaps()`);
for (const invalid of [{copy: 1}, {copy: ['']}, {' ': 'ctrl+c'}])
  assert.ok(!keybindingsSchema.safeParse(invalid).success);
for (const value of maps) {
  for (const other of maps) {
    checkReplay(value, {kind: 'valid', keymaps: other});
  }
  for (const kind of ['missing', 'unreadable', 'invalid'] as const) checkReplay(value, {kind});
  checkSeed({kind: 'parsed-keymaps', keymaps: value});
}
for (const kind of ['parsed-empty', 'parsed-invalid', 'freshly-created', 'fell-back'] as const) checkSeed({kind});

const model = await readFile('app/config/keybindings-policy.dfy.gen', 'utf8');
const abstract = 'function {:axiom} emptyUserKeymaps(): UserKeymaps\n\ntype UserKeymaps(==)';
assert.ok(model.includes(abstract), 'Review the changed model boundary');
const concrete = `datatype Binding = Single(shortcut: string) | Many(shortcuts: seq<string>)
type UserKeymaps = map<string, Binding>
function emptyUserKeymaps(): UserKeymaps { map[] }`;
const directory = 'dist/keymap-model';
await mkdir(directory, {recursive: true});
const program = `${model.replace(abstract, concrete)}\nmethod Main() {\n${checks.join('\n')}\n}\n`;
await writeFile(`${directory}/Comparison.dfy`, program);
execFileSync('dafny', ['run', '--target:py', '--no-verify', 'Comparison.dfy'], {cwd: directory, stdio: 'inherit'});
console.log(`Checked ${checks.length} keymap model comparisons.`);
