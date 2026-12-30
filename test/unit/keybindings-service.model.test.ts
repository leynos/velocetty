/** @file KB-SVC-2: the service refines the verified policy under command sequences. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {createKeybindingsService} from '../../app/config/keybindings';
import {keybindingsCodec, parseKeybindingsText, serializeKeybindings} from '../../app/config/keybindings-codec';
import {
  type KeybindingsObservation,
  type LegacyKeymapsSource,
  type UserKeymaps,
  decideBootstrap,
  specLatestAccepted
} from '../../app/config/keybindings-policy';
import {createMemoryKeybindingsStore, type MemoryKeybindingsStore} from '../testUtils/memory-keybindings-store';
import {KEYBINDINGS_PROPERTY_SEED, keymapsArb, textDocArb} from '../testUtils/keybindings-arbitraries';

const SOURCE = 'model-keybindings.json5';
const MAX_COMMANDS = 50;
const PROPERTY_RUNS = 60;
const PROPERTY_OPTIONS = {numRuns: PROPERTY_RUNS, seed: KEYBINDINGS_PROPERTY_SEED, verbose: true} as const;
type FileModel =
  | {readonly kind: 'text'; readonly text: string}
  | {readonly kind: 'missing'}
  | {readonly kind: 'unreadable'};

type Model = {
  file: FileModel;
  history: KeybindingsObservation[];
  pendingWriteFailure: boolean;
  started: boolean;
  /** A seed applied in memory whose write never reached the file. */
  unsavedSeed: boolean;
  writeAttempts: number;
};

type Real = {
  readonly service: ReturnType<typeof createKeybindingsService>;
  readonly store: MemoryKeybindingsStore;
};

type Setup = {readonly model: Model; readonly real: Real};

const validTextArb = keymapsArb.map((keymaps) => serializeKeybindings(keymaps));
const invalidTextArb = textDocArb.filter((text) => parseKeybindingsText(text, SOURCE).kind === 'invalid');

const legacyArb: fc.Arbitrary<LegacyKeymapsSource> = fc.oneof(
  keymapsArb.map((keymaps): LegacyKeymapsSource => ({keymaps, kind: 'parsed-keymaps'})),
  fc.constant<LegacyKeymapsSource>({kind: 'parsed-empty'}),
  fc.constant<LegacyKeymapsSource>({kind: 'parsed-invalid'}),
  fc.constant<LegacyKeymapsSource>({kind: 'freshly-created'}),
  fc.constant<LegacyKeymapsSource>({kind: 'fell-back'})
);

/**
 * Maps the modelled file state to the observation the verified policy would
 * derive from it.
 *
 * Modelling parse failures here keeps the model independent of the service
 * under test, so agreement between them means something.
 */
const observationFromFile = (file: FileModel): KeybindingsObservation => {
  switch (file.kind) {
    case 'missing': {
      return {kind: 'missing'};
    }
    case 'unreadable': {
      return {kind: 'unreadable'};
    }
    case 'text': {
      const parsed = parseKeybindingsText(file.text, SOURCE);
      return parsed.kind === 'ok' ? {keymaps: parsed.keymaps, kind: 'valid'} : {kind: 'invalid'};
    }
  }
};

/** Derives the active keymaps the verified specification predicts for the model. */
const expectedActive = (history: readonly KeybindingsObservation[]) => specLatestAccepted([...history]) ?? {};

/** Checks the real service and store against the model after one command. */
const observe = (
  model: Model,
  real: Real,
  outcome: ReturnType<Real['service']['reload']>,
  historyBefore: readonly KeybindingsObservation[]
): void => {
  expect(real.service.active()).toEqual(expectedActive(model.history));
  if (outcome.kind === 'kept') {
    const previous = specLatestAccepted([...historyBefore]);
    expect(outcome.basis).toBe(previous === null ? 'empty' : 'last-known-good');
  } else {
    expect(outcome.keymaps).toEqual(expectedActive(model.history));
  }
  expect(real.store.writeAttempts()).toBe(model.writeAttempts);
};

const command = (
  name: string,
  run: (model: Model, real: Real) => void,
  check: (model: Readonly<Model>) => boolean = () => true
): fc.Command<Model, Real> => ({check, run, toString: () => name});

const DELETE_FILE = command('delete file', (model, real) => {
  model.file = {kind: 'missing'};
  real.store.setMissing();
});

const MAKE_UNREADABLE = command('make unreadable', (model, real) => {
  model.file = {kind: 'unreadable'};
  real.store.setUnreadable();
});

const FAIL_NEXT_WRITE = command('fail next write', (model, real) => {
  model.pendingWriteFailure = true;
  real.store.failNextWrite();
});

const EXTERNAL_COMMANDS: readonly fc.Arbitrary<fc.Command<Model, Real>>[] = [
  validTextArb.map((text) =>
    command('set valid', (model, real) => {
      model.file = {kind: 'text', text};
      real.store.setText(text);
    })
  ),
  invalidTextArb.map((text) =>
    command('set invalid', (model, real) => {
      model.file = {kind: 'text', text};
      real.store.setText(text);
    })
  ),
  fc.constant(DELETE_FILE),
  fc.constant(MAKE_UNREADABLE),
  fc.constant(FAIL_NEXT_WRITE)
];

type StartModelResult = {
  readonly decisionKind: ReturnType<typeof decideBootstrap>['kind'];
  readonly observation: KeybindingsObservation | null;
  /** Whether a seed decision's write actually reached the modelled file. */
  readonly seedWritten: boolean;
};

/** Only an attempted write consumes the next injected failure. */
const recordWriteAttempt = (model: Model) => {
  const failed = model.pendingWriteFailure;
  model.pendingWriteFailure = false;
  model.writeAttempts += 1;
  return failed;
};

/** Applies the bootstrap decision to the model, mirroring the verified policy. */
const applyStartCommand = (model: Model, legacy: LegacyKeymapsSource): StartModelResult => {
  model.started = true;
  const fileState = model.file.kind === 'text' ? 'present' : model.file.kind;
  const decision = decideBootstrap({file: fileState, legacy});
  if (decision.kind === 'defer') {
    return {decisionKind: decision.kind, observation: null, seedWritten: false};
  }
  if (decision.kind === 'write-nothing') {
    return {decisionKind: decision.kind, observation: observationFromFile(model.file), seedWritten: false};
  }

  const shouldFailWrite = recordWriteAttempt(model);
  // A seed that could not be written still applies in memory, so the model
  // remembers it until a read proves the file exists.
  model.unsavedSeed = shouldFailWrite;
  if (!shouldFailWrite) {
    model.file = {kind: 'text', text: serializeKeybindings(decision.keymaps)};
  }
  return {
    decisionKind: decision.kind,
    observation: {keymaps: decision.keymaps, kind: 'valid'},
    seedWritten: !shouldFailWrite
  };
};

/** States the outcome the service must report for the modelled start. */
const expectStartOutcome = (
  outcome: ReturnType<Real['service']['start']>,
  {decisionKind, observation, seedWritten}: StartModelResult
): void => {
  if (decisionKind === 'seed') {
    // A seed that could not be written still applies in memory, but it is not
    // reported as a completed migration.
    expect(outcome).toMatchObject({kind: 'applied', origin: seedWritten ? 'seeded' : 'seeded-unsaved'});
    return;
  }
  if (observation?.kind === 'valid') {
    expect(outcome).toMatchObject({kind: 'applied', origin: 'file'});
    return;
  }
  if (observation?.kind === 'missing') {
    expect(outcome).toMatchObject({kind: 'applied', origin: 'missing'});
    return;
  }
  expect(outcome.kind).toBe('kept');
};

/** The `start` command for one legacy source, valid only before the service starts. */
const startWith = (legacy: LegacyKeymapsSource): fc.Command<Model, Real> =>
  command(
    'start',
    (model, real) => {
      const historyBefore = [...model.history];
      const modelled = applyStartCommand(model, legacy);
      if (modelled.observation !== null) {
        model.history.push(modelled.observation);
      }

      const outcome = real.service.start(legacy);
      observe(model, real, outcome, historyBefore);
      expectStartOutcome(outcome, modelled);
    },
    (model) => !model.started
  );

const START_COMMAND: fc.Arbitrary<fc.Command<Model, Real>> = legacyArb.map((legacy) => startWith(legacy));

const RELOAD = command('reload', (model, real) => {
  const historyBefore = [...model.history];
  // A readable file supersedes any seed that never reached the disk; a
  // still-missing file leaves the unsaved seed in effect instead of
  // reporting the absence as a deliberate reset.
  const preservesUnsavedSeed = model.file.kind === 'missing' && model.unsavedSeed;
  if (model.file.kind === 'text') {
    model.unsavedSeed = false;
  }
  const observation = observationFromFile(model.file);
  if (!preservesUnsavedSeed) {
    model.history.push(observation);
  }

  const outcome = real.service.reload();
  observe(model, real, outcome, historyBefore);
  if (preservesUnsavedSeed) {
    expect(outcome).toMatchObject({kind: 'applied', origin: 'seeded-unsaved'});
    return;
  }
  if (observation.kind === 'valid') {
    expect(outcome).toMatchObject({kind: 'applied', origin: 'file'});
  } else if (observation.kind === 'missing') {
    expect(outcome).toMatchObject({kind: 'applied', origin: 'missing'});
  } else {
    expect(outcome.kind).toBe('kept');
  }
});

const RELOAD_COMMAND = fc.constant(RELOAD);

/** The `import valid` command for one document, which must leave the active map alone. */
const importValidWith = (text: string): fc.Command<Model, Real> =>
  command('import valid', (model, real) => {
    const before = real.service.active();
    const historyBefore = [...model.history];
    const failed = model.file.kind === 'unreadable' || recordWriteAttempt(model);
    if (!failed) {
      model.file = {kind: 'text', text};
      // The import wrote the file, so a seed that never persisted is gone.
      model.unsavedSeed = false;
    }

    const outcome = real.service.importKeybindings({sourceLabel: SOURCE, text});

    expect(outcome.kind).toBe(failed ? 'failed' : 'written');
    expect(real.service.active()).toEqual(before);
    expect(model.history).toEqual(historyBefore);
    expect(real.store.writeAttempts()).toBe(model.writeAttempts);
  });

const IMPORT_VALID_COMMAND: fc.Arbitrary<fc.Command<Model, Real>> = validTextArb.map((text) => importValidWith(text));

const IMPORT_INVALID_COMMAND: fc.Arbitrary<fc.Command<Model, Real>> = invalidTextArb.map((text) =>
  command('import invalid', (model, real) => {
    const before = real.service.active();
    const attemptsBefore = model.writeAttempts;
    const fileBefore = model.file;

    const outcome = real.service.importKeybindings({sourceLabel: SOURCE, text});

    expect(outcome.kind).toBe('invalid');
    expect(real.service.active()).toEqual(before);
    expect(model.file).toEqual(fileBefore);
    expect(real.store.writeAttempts()).toBe(attemptsBefore);
  })
);

const EXPORT_COMMAND = fc.constant(
  command('export', (model, real) => {
    const attemptsBefore = model.writeAttempts;
    const outcome = real.service.exportKeybindings();

    switch (model.file.kind) {
      case 'missing': {
        expect(outcome).toEqual({kind: 'missing'});
        break;
      }
      case 'unreadable': {
        expect(outcome.kind).toBe('unreadable');
        break;
      }
      case 'text': {
        const parsed = parseKeybindingsText(model.file.text, SOURCE);
        expect(outcome).toEqual(
          parsed.kind === 'ok'
            ? {kind: 'stored', text: model.file.text}
            : {kind: 'invalid', text: model.file.text, diagnostics: parsed.diagnostics}
        );
        break;
      }
    }
    expect(real.store.writeAttempts()).toBe(attemptsBefore);
  })
);

const ALL_COMMANDS: readonly fc.Arbitrary<fc.Command<Model, Real>>[] = [
  ...EXTERNAL_COMMANDS,
  START_COMMAND,
  RELOAD_COMMAND,
  IMPORT_VALID_COMMAND,
  IMPORT_INVALID_COMMAND,
  EXPORT_COMMAND
];

// A failing sequence prints its own `replayPath` hint, so no option is needed.
const commandsArb = fc.commands([...ALL_COMMANDS], {maxCommands: MAX_COMMANDS});

/** A fresh model and real service pair, both starting from a missing file. */
const setup = (): Setup => {
  const store = createMemoryKeybindingsStore(SOURCE);
  const service = createKeybindingsService({codec: keybindingsCodec, report: () => {}, store});
  return {
    model: {
      file: {kind: 'missing'},
      history: [],
      pendingWriteFailure: false,
      started: false,
      unsavedSeed: false,
      writeAttempts: 0
    },
    real: {service, store}
  };
};

test('KB-SVC-2 the service refines the policy under any command sequence', () => {
  fc.assert(
    fc.property(commandsArb, (commands) => fc.modelRun(setup, commands)),
    PROPERTY_OPTIONS
  );
});

/** A concrete legacy source, so the fixed runs below need no generator. */
const FIXED_KEYMAPS: UserKeymaps = {'window:new': 'ctrl+alt+n'};
const FIXED_LEGACY: LegacyKeymapsSource = {keymaps: FIXED_KEYMAPS, kind: 'parsed-keymaps'};
const FIXED_TEXT = serializeKeybindings(FIXED_KEYMAPS);

test('KB-SVC-2 fixed: a failed seed survives a missing-file reload', () => {
  // The write never reached the disk, so the reload must keep the in-memory
  // seed rather than reporting the still-missing file as a deliberate reset.
  fc.modelRun(setup, [FAIL_NEXT_WRITE, startWith(FIXED_LEGACY), RELOAD]);
});

test('KB-SVC-2 fixed: start seeds from parsed legacy keymaps', () => {
  fc.modelRun(setup, [startWith(FIXED_LEGACY)]);
});

test('KB-SVC-2 fixed: reload applies the file', () => {
  fc.modelRun(setup, [RELOAD]);
});

test('KB-SVC-2 fixed: a refused import leaves the pending write failure intact', () => {
  const attempt = importValidWith(FIXED_TEXT);
  fc.modelRun(setup, [MAKE_UNREADABLE, FAIL_NEXT_WRITE, attempt, DELETE_FILE, attempt, attempt, RELOAD]);
});

test('KB-SVC-2 fixed: a successful import clears the unsaved seed', () => {
  // The failed seed write leaves a genuinely unsaved seed in memory, so the
  // import is what clears it. Deleting the file afterwards must then report a
  // plain missing file rather than the retained seed.
  fc.modelRun(setup, [FAIL_NEXT_WRITE, startWith(FIXED_LEGACY), importValidWith(FIXED_TEXT), DELETE_FILE, RELOAD]);
});

test('KB-SVC-2 non-vacuity: every command is generated', () => {
  const samples = fc.sample(commandsArb, {numRuns: 60, seed: KEYBINDINGS_PROPERTY_SEED});
  const names = new Set(samples.flatMap((commands) => [...commands].map((entry) => entry.toString())));

  expect([...names].toSorted()).toEqual([
    'delete file',
    'export',
    'fail next write',
    'import invalid',
    'import valid',
    'make unreadable',
    'reload',
    'set invalid',
    'set valid',
    'start'
  ]);
});
