/**
 * @file Pin the editor request, IPC response and Settings result contracts.
 * Each failing assignment isolates one member so unrelated fields cannot
 * accidentally keep a negative check passing.
 */
import {expectTypeOf, test} from 'bun:test';
import type {RendererEvents} from '@shared/types/common';
import type {CommandHandler} from '../../app/commands';
import type {SettingsViewProps} from '../../lib/settings/components/settings-view';

type EditorResult = RendererEvents['config editor result'];
type EditorView = Pick<SettingsViewProps, 'editorResult' | 'onDismissEditorResult'>;

test('requester routing and the editor result require explicit metadata', () => {
  // @ts-expect-error Only requester routing can override focused dispatch.
  const target: CommandHandler['target'] = 'focused';
  // @ts-expect-error Every response reports whether the editor opened.
  const missing: EditorResult = {};
  // @ts-expect-error A string cannot stand in for the boolean response.
  const invalid: EditorResult = {opened: 'false'};
  // @ts-expect-error The view must distinguish an absent result from failure.
  const noResult: EditorView = {onDismissEditorResult: () => {}};
  // @ts-expect-error The view must support dismissal even before the first result.
  const noDismiss: EditorView = {editorResult: null};
  void [target, missing, invalid, noResult, noDismiss];
  expectTypeOf<EditorResult>().toEqualTypeOf<{opened: boolean}>();
  expectTypeOf<CommandHandler['target']>().toEqualTypeOf<'requester' | undefined>();
});
