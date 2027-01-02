/** @file In-memory `KeybindingsStore` for the KB-SVC service tests. */
/*
 * The double records every write attempt and can be switched to fail exactly
 * one write. Reads return whatever file state the test last set, so service
 * tests observe the same interface the file adapter provides.
 */
import type {
  KeybindingsReadOutcome,
  KeybindingsStorageFailure,
  KeybindingsStore,
  KeybindingsWriteOutcome
} from '../../app/config/keybindings-ports';

export type MemoryKeybindingsStore = KeybindingsStore & {
  /** How many writes were attempted, successful or not. */
  readonly writeAttempts: () => number;
  /** The text of each successful write, in order. */
  readonly writtenTexts: () => readonly string[];
  readonly setText: (text: string) => void;
  readonly setMissing: () => void;
  readonly setUnreadable: (failure?: KeybindingsStorageFailure) => void;
  /** Makes the next write fail, then clears the fault. */
  readonly failNextWrite: (failure?: KeybindingsStorageFailure) => void;
};

/**
 * Builds an in-memory store whose file state, faults, and writes a test drives.
 *
 * The label only appears in diagnostics, so a test can tell two doubles apart
 * without touching a real file.
 *
 * @example
 * ```ts
 * const store = createMemoryKeybindingsStore();
 * store.setMissing();
 * store.failNextWrite('permission');
 * store.write('{}'); // {failure: 'permission', kind: 'failed'}
 * ```
 */
export const createMemoryKeybindingsStore = (label = 'memory-keybindings.json5'): MemoryKeybindingsStore => {
  let file: KeybindingsReadOutcome = {kind: 'missing'};
  let attempts = 0;
  let pendingFailure: KeybindingsStorageFailure | undefined;
  const written: string[] = [];

  /** Applies a pending one-shot failure, otherwise records the text as the file state. */
  const write = (text: string): KeybindingsWriteOutcome => {
    attempts += 1;
    if (pendingFailure !== undefined) {
      const failure = pendingFailure;
      pendingFailure = undefined;
      return {failure, kind: 'failed'};
    }
    written.push(text);
    file = {kind: 'present', text};
    return {kind: 'written'};
  };

  /** Mirrors the file adapter's refusal to replace a raced or unreadable file. */
  const createIfAbsent: KeybindingsStore['createIfAbsent'] = (text) => {
    if (file.kind === 'missing') return write(text);
    attempts += 1;
    return file.kind === 'present' ? {kind: 'existing'} : {failure: file.failure, kind: 'failed'};
  };

  return {
    createIfAbsent,
    failNextWrite: (failure = 'other') => {
      pendingFailure = failure;
    },
    label,
    peek: () => file,
    read: () => file,
    setMissing: () => {
      file = {kind: 'missing'};
    },
    setText: (text) => {
      file = {kind: 'present', text};
    },
    setUnreadable: (failure = 'other') => {
      file = {failure, kind: 'unreadable'};
    },
    write,
    writeAttempts: () => attempts,
    writtenTexts: () => written
  };
};
