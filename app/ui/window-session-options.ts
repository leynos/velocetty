/** @file Assemble local session options from already resolved profile and directory values. */
import type {ProfileId, SessionId, sessionExtraOptions} from '@shared/types/common';
import type {configOptions} from '@shared/types/config';

export type SessionOptions = sessionExtraOptions & {
  kind?: 'ssh';
  shell?: string;
  shellArgs?: string[];
  uid: SessionId;
  profile: ProfileId;
};

/** Example: an approved launch cwd overrides the inherited or configured directory. */
export function resolveSessionOptions(
  options: sessionExtraOptions,
  defaults: Pick<configOptions, 'shell' | 'shellArgs'> & {cwd: string; uid: SessionId; profile: ProfileId}
): SessionOptions {
  const {cwd, uid, profile, shell, shellArgs} = defaults;
  return {cwd, splitDirection: undefined, shell, shellArgs: [...shellArgs], ...options, profile, uid};
}
