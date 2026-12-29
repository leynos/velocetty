/** @file Parses shell arguments without tokenizing or trimming their contents. */
import {isString} from '@shared/types/guards';
import type {CoercionResult} from './coerce';

/** Checks the wire shape before display, e.g. ["bash", "-l"] passes. */
export const isArgumentList = (value: unknown): value is string[] =>
  Array.isArray(value) && [...value].every((arg: unknown) => isString(arg));

/** Parses a draft for submission, e.g. '[""]' retains one empty argument. */
export const coerceShellArguments = (raw: string): CoercionResult => {
  try {
    const args: unknown = JSON.parse(raw);
    if (isArgumentList(args) && args.every((arg) => !arg.includes('\0'))) {
      return {ok: true, value: args};
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
  }
  return {ok: false, failure: {reason: 'invalid-shell-arguments'}};
};
