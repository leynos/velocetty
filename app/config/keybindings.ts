/** @file JSON5-backed user keybindings service, bootstrap, and import/export laws. */
/*
 * The service owns the last-known-good state. It reads and writes through the
 * neutral ports in `keybindings-ports`, so the rules that matter (no reload
 * writes, no unreadable file is overwritten, import is verbatim) are testable
 * without a filesystem and without any presentation dependency.
 */
import {admitSourceBytes} from './bounded-file-policy';
import {utf8ByteCount} from './bounded-utf8-reader';
import type {configValidationDiagnostic} from '@shared/types/config';
import {
  activeKeymaps,
  bootstrapObservation,
  decideBootstrap,
  initialKeybindingsState,
  observeKeybindings,
  type BootstrapDecision,
  type KeybindingsObservation,
  type LegacyKeymapsSource,
  type UserKeymaps
} from './keybindings-policy';
import type {
  KeybindingsBasis,
  KeybindingsExport,
  KeybindingsImportOutcome,
  KeybindingsImportRequest,
  KeybindingsLoadOutcome,
  KeybindingsReadOutcome,
  KeybindingsReporter,
  KeybindingsStorageFailure,
  KeybindingsStore,
  KeybindingsTextCodec,
  KeybindingsWriteOutcome
} from './keybindings-ports';

export type {
  KeybindingsBasis,
  KeybindingsCreateOutcome,
  KeybindingsExport,
  KeybindingsImportOutcome,
  KeybindingsImportRequest,
  KeybindingsLoadOutcome,
  KeybindingsNotice,
  KeybindingsReadOutcome,
  KeybindingsReporter,
  KeybindingsStorageFailure,
  KeybindingsStore,
  KeybindingsTextCodec,
  KeybindingsWriteOutcome
} from './keybindings-ports';
export type {ConfigImportNotify} from './import-report';

/** A bootstrap decision that writes a seed. */
type SeedDecision = Extract<BootstrapDecision, {kind: 'seed'}>;

/**
 * Names where the applied keymaps came from.
 *
 * A seed that could not be written still applies in memory, but only a written
 * file counts as a completed migration.
 */
const seedOrigin = (outcome: KeybindingsWriteOutcome): 'seeded' | 'seeded-unsaved' =>
  outcome.kind === 'written' ? 'seeded' : 'seeded-unsaved';

/** A rejected read to report, with the bounded reason that explains it. */
type RejectedRead =
  | {readonly cause: 'invalid'; readonly diagnostics: readonly configValidationDiagnostic[]}
  | {readonly cause: 'unreadable'; readonly failure: KeybindingsStorageFailure};

/**
 * Reduces diagnostics to the pair that decides whether a repeat is new.
 *
 * A reload that fails the same way must not notify again, so the service
 * compares these signatures instead of the whole diagnostic objects.
 *
 * @example
 * ```ts
 * diagnosticsSignature([{message: 'bad', path: '/x', suggestedFix: ''}]); // '/x/bad'
 * ```
 */
const diagnosticsSignature = (diagnostics: readonly configValidationDiagnostic[]): string =>
  JSON.stringify(diagnostics.map((entry) => [entry.path, entry.message]));

/**
 * Copies a keymaps payload, including every shortcut array.
 *
 * The verified policy retains an opaque payload, so it cannot promise that the
 * payload's contents stay unchanged. Copying at the service boundary keeps a
 * caller from rewriting the accepted state through a returned map.
 */
const copyKeymaps = (keymaps: UserKeymaps): UserKeymaps =>
  Object.fromEntries(
    Object.entries(keymaps).map(([command, shortcuts]) => [
      command,
      Array.isArray(shortcuts) ? [...shortcuts] : shortcuts
    ])
  );

/**
 * Creates the keybindings service.
 *
 * State changes only through `start` and `reload`. `reload` never writes, and
 * `importKeybindings` writes but changes no state until the next reload, so
 * every state change has exactly one path.
 *
 * @example
 * ```ts
 * const service = createKeybindingsService({codec, report, store});
 * service.start({kind: 'parsed-empty'}); // seeds an empty file when missing
 * service.exportKeybindings(); // {kind: 'stored', text: '...'}
 * ```
 */
export const createKeybindingsService = (dependencies: {
  readonly codec: KeybindingsTextCodec;
  readonly store: KeybindingsStore;
  readonly report: KeybindingsReporter;
}) => {
  const {codec, report, store} = dependencies;
  let state = initialKeybindingsState;
  let isStarted = false;
  let lastShownDiagnostics = '';
  // A seed that could not be written is still in effect for this session, so a
  // reload must not mistake the still-missing file for a deliberate reset.
  let hasUnsavedSeed = false;

  /** Advances the state through the verified policy and reports what it did. */
  const applyObservation = (observation: KeybindingsObservation) => {
    const result = observeKeybindings(state, observation);
    state = result.state;
    return result;
  };

  /** The keymaps in effect, copied so callers cannot mutate accepted state. */
  const exposedKeymaps = (): UserKeymaps => copyKeymaps(activeKeymaps(state));

  /** Reports the current keymaps unchanged because start-up deferred the seed. */
  const describeDeferred = (): KeybindingsLoadOutcome => ({
    basis: state.lastAccepted === null ? 'empty' : 'last-known-good',
    cause: 'deferred',
    diagnostics: [],
    keymaps: exposedKeymaps(),
    kind: 'kept'
  });

  /** Applies a rejected read and tells the edge what is actually in effect. */
  const describeRejectedRead = (rejected: RejectedRead): KeybindingsLoadOutcome => {
    const result = applyObservation({kind: rejected.cause});
    const basis: KeybindingsBasis = result.usedLastKnownGood ? 'last-known-good' : 'empty';
    if (rejected.cause === 'invalid') {
      const signature = diagnosticsSignature(rejected.diagnostics);
      if (signature !== lastShownDiagnostics) {
        lastShownDiagnostics = signature;
        report({basis, diagnostics: rejected.diagnostics, kind: 'invalid-file'});
      }
      return {basis, cause: rejected.cause, diagnostics: rejected.diagnostics, keymaps: exposedKeymaps(), kind: 'kept'};
    }
    report({basis, failure: rejected.failure, kind: 'unreadable-file'});
    return {
      basis,
      cause: rejected.cause,
      failure: rejected.failure,
      diagnostics: [],
      keymaps: exposedKeymaps(),
      kind: 'kept'
    };
  };

  /**
   * Applies one read outcome; never writes.
   *
   * Start-up already holds the read that decided the bootstrap, so it passes
   * that outcome here instead of reading the file a second time. A second read
   * could observe a different file and make the decision and the applied state
   * disagree.
   */
  const applyReadOutcome = (readOutcome: KeybindingsReadOutcome): KeybindingsLoadOutcome => {
    if (readOutcome.kind === 'missing') {
      // The seed never reached the disk, so the file is still missing for a
      // reason the user did not choose. Keep the shortcuts it put in effect.
      if (hasUnsavedSeed) {
        return {keymaps: exposedKeymaps(), kind: 'applied', origin: 'seeded-unsaved'};
      }
      applyObservation({kind: 'missing'});
      lastShownDiagnostics = '';
      return {keymaps: exposedKeymaps(), kind: 'applied', origin: 'missing'};
    }
    if (readOutcome.kind === 'unreadable') {
      // An unreadable file may still be missing: a permission failure on a
      // parent directory hides whether the seed ever landed. Keep the flag so
      // a later successful read can still tell the two cases apart.
      return describeRejectedRead({cause: 'unreadable', failure: readOutcome.failure});
    }
    // The file exists again, so any earlier unsaved seed is superseded.
    hasUnsavedSeed = false;

    const parsed = codec.parse(readOutcome.text, store.label);
    if (parsed.kind === 'invalid') {
      report({diagnostics: parsed.diagnostics, kind: 'diagnostics', label: store.label});
      return describeRejectedRead({cause: 'invalid', diagnostics: parsed.diagnostics});
    }
    lastShownDiagnostics = '';
    applyObservation({keymaps: parsed.keymaps, kind: 'valid'});
    return {keymaps: exposedKeymaps(), kind: 'applied', origin: 'file'};
  };

  /** Reads once and applies the result; never writes. */
  const readCurrentFile = (): KeybindingsLoadOutcome => applyReadOutcome(store.read());

  /** Creates the seed only while the target is absent. */
  const seedFile = (decision: SeedDecision): KeybindingsLoadOutcome => {
    const text = codec.serialize(decision.keymaps);
    const writeOutcome = store.createIfAbsent(text);
    if (writeOutcome.kind === 'existing') {
      // A concurrent writer won the create race; its file is authoritative.
      return readCurrentFile();
    }
    if (writeOutcome.kind === 'failed') {
      // Preparation can fail after another process creates the configured
      // file, before the adapter reaches the atomic publish operation.
      const afterFailure = store.read();
      if (afterFailure.kind !== 'missing') {
        return applyReadOutcome(afterFailure);
      }
    }
    const observation = bootstrapObservation(decision, writeOutcome.kind);
    hasUnsavedSeed = writeOutcome.kind === 'failed';
    if (writeOutcome.kind === 'failed') {
      report({failure: writeOutcome.failure, kind: 'seed-failed'});
    }
    if (observation === null) {
      return describeDeferred();
    }
    lastShownDiagnostics = '';
    applyObservation(observation);
    const outcome: KeybindingsLoadOutcome = {
      keymaps: exposedKeymaps(),
      kind: 'applied',
      origin: seedOrigin(writeOutcome)
    };
    // Reported only when the write landed; an unsaved seed leaves nothing on
    // disk for the caller to compare against.
    if (writeOutcome.kind === 'written') {
      Object.assign(outcome, {writtenText: text});
    }
    return outcome;
  };

  /**
   * Runs the start-up bootstrap, or a plain reload when start-up already ran.
   *
   * Only this call may seed; every later state change goes through `reload`.
   * Start-up cleanup belongs to the edge that owns the adapter, not here.
   */
  const start = (legacy: LegacyKeymapsSource): KeybindingsLoadOutcome => {
    // Start-up bootstrap runs once; a second call is just a reload.
    if (isStarted) {
      return readCurrentFile();
    }
    isStarted = true;

    // One read decides the bootstrap and, for `write-nothing`, supplies the
    // observation as well. Reading again here could apply a file the decision
    // never saw.
    const readOutcome = store.read();
    const decision = decideBootstrap({file: readOutcome.kind, legacy});
    if (decision.kind === 'write-nothing') {
      return applyReadOutcome(readOutcome);
    }
    if (decision.kind === 'defer') {
      return describeDeferred();
    }
    return seedFile(decision);
  };

  /** Reads and applies the file again; never writes. */
  const reload = (): KeybindingsLoadOutcome => readCurrentFile();

  /**
   * Validates importer-supplied text and stores it verbatim.
   *
   * The active keymaps change on the next reload, so an import cannot leave the
   * session in a state that disagrees with the file on disk.
   */
  const importKeybindings = ({sourceLabel, text}: KeybindingsImportRequest): KeybindingsImportOutcome => {
    if (admitSourceBytes(utf8ByteCount(text), 'keybindings') === 'too-large') {
      report({failure: 'too-large', kind: 'import-failed'});
      return {kind: 'failed', failure: 'too-large'};
    }
    const parsed = codec.parse(text, sourceLabel);
    if (parsed.kind === 'invalid') {
      return {diagnostics: parsed.diagnostics, kind: 'invalid'};
    }
    // Import replaces the complete document, but a bounded read refusal
    // still protects the original file, even when the proposed text is small.
    const current = store.peek();
    if (current.kind === 'unreadable' && current.failure === 'too-large') {
      report({failure: current.failure, kind: 'import-failed'});
      return {failure: current.failure, kind: 'failed'};
    }
    const writeOutcome = store.write(text);
    if (writeOutcome.kind === 'failed') {
      report({failure: writeOutcome.failure, kind: 'import-failed'});
      return {failure: writeOutcome.failure, kind: 'failed'};
    }
    // The import wrote the file, so a seed that never persisted is superseded.
    hasUnsavedSeed = false;
    return {kind: 'written'};
  };

  /**
   * Returns the stored text for an exporter, reporting why when it cannot.
   *
   * The text is returned unchanged rather than re-serialized, so an export
   * preserves the user's comments and formatting.
   */
  const exportKeybindings = (): KeybindingsExport => {
    // Export is a query, so it must not add a read span or a warning.
    const readOutcome = store.peek();
    if (readOutcome.kind === 'missing') {
      return {kind: 'missing'};
    }
    if (readOutcome.kind === 'unreadable') {
      return {failure: readOutcome.failure, kind: 'unreadable'};
    }
    const parsed = codec.parse(readOutcome.text, store.label);
    return parsed.kind === 'ok'
      ? {kind: 'stored', text: readOutcome.text}
      : {diagnostics: parsed.diagnostics, kind: 'invalid', text: readOutcome.text};
  };

  /** The keymaps currently in effect; a query with no side effects. */
  const active = (): UserKeymaps => exposedKeymaps();

  return {active, exportKeybindings, importKeybindings, reload, start};
};
