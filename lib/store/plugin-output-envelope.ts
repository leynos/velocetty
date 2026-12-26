/** @file Carries explicit source ownership between the final plugin boundary and the writer. */
import {isObject} from '@shared/types/guards';
import type {OutputSourceGroup} from '../utils/output-source-group';

const envelopeKind = Symbol('plugin-output');
export type PluginOutputEnvelope = Readonly<{
  kind: typeof envelopeKind;
  action: unknown;
  source: OutputSourceGroup;
}>;

/** Wraps a forwarded write without changing the plugin's action.
 * Example: next(pluginOutputEnvelope(write, source)) is consumed before Redux.
 */
export const pluginOutputEnvelope = (action: unknown, source: OutputSourceGroup): PluginOutputEnvelope => ({
  kind: envelopeKind,
  action,
  source
});

/** Recognizes only envelopes made with the module-private discriminant.
 * Example: readPluginOutputEnvelope(action)?.source supplies explicit writer ownership.
 */
export const readPluginOutputEnvelope = (value: unknown): PluginOutputEnvelope | undefined => {
  if (!isObject(value)) return;
  if (!('kind' in value)) return;
  if (value.kind !== envelopeKind) return;
  // SAFETY: Only this module can construct the private discriminant.
  return value as PluginOutputEnvelope;
};
