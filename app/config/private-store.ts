/** @file Read Electron's private config.json without resetting damaged state. */
import JSON5 from 'json5';
import {boundedErrorCode} from '../utils/error-code';
import type {JsonObject, JsonValue} from '@shared/types/json';
import {isNumber, isJsonObject} from '../utils/runtime-guards';

type PrivateStore = {
  get(key: string): JsonValue | undefined;
  set(key: string, value: JsonValue): void;
};

type OpenStore = (options: {deserialize: (text: string) => JsonObject}) => PrivateStore;

class InvalidState extends Error {}

// JSON5 permits non-finite numbers. A later strict JSON write would silently
// replace those with null, even when the user changed an unrelated field.
function checkNumber<T>(_key: string, value: T): T {
  if (isNumber(value) && !Number.isFinite(value)) throw new InvalidState();
  return value;
}

function parseState(text: string): JsonObject {
  let state: unknown;
  try {
    state = JSON.parse(text, checkNumber);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    state = JSON5.parse(text, checkNumber);
  }
  if (!isJsonObject(state)) throw new InvalidState();
  return state;
}

function deserialize(text: string): JsonObject {
  try {
    return parseState(text);
  } catch (error) {
    // Excessively nested JSON can exceed the parser's call stack.
    if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
    throw new InvalidState('Cannot decode private state', {cause: error});
  }
}

/**
 * Open lazily and retry on the next operation after a failed constructor.
 * The store rereads on both get and set, including after a live edit. Never
 * give it an empty replacement on a parse failure, which would allow a
 * subsequent cache write to discard the user's original file.
 *
 * @example
 * const cache = createPrivateStore((options) => new Config(options));
 * cache.get('hyper.plugins'); // undefined if the store needs repair
 */
export function createPrivateStore(open: OpenStore): PrivateStore {
  let store: PrivateStore | undefined;
  let warned = false;

  function attempt<T>(operation: (current: PrivateStore) => T): T | undefined {
    try {
      store ??= open({deserialize});
      const result = operation(store);
      warned = false;
      return result;
    } catch (error) {
      if (!(error instanceof InvalidState) && !boundedErrorCode(error)) throw error;
      if (!warned) console.warn('[state] Cannot use private config.json. Check its syntax and permissions.');
      warned = true;
      return undefined;
    }
  }

  return {
    get: (key) => attempt((current) => current.get(key)),
    set: (key, value) => attempt((current) => current.set(key, value))
  };
}
