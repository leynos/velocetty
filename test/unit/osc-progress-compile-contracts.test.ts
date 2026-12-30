/** @file Check that plug-in authors see the same progress types as the session reducer. */
import {expectTypeOf, test} from 'bun:test';
import type {ProgressHandle} from '../../lib/progress/progress-adapter';
import type {TabProgress} from '../../lib/progress/progress-state';
import type {ProgressReport, SessionProgressEvent} from '../../shared/src/types/progress';
import type {ITab, TabProps, TermProps, session} from '../../typings/hyper';

test('pane reports and tab summaries retain their distinct public contracts', () => {
  expectTypeOf<ProgressReport['kind']>().toEqualTypeOf<'normal' | 'error' | 'indeterminate' | 'paused'>();
  expectTypeOf<Extract<ProgressReport, {kind: 'normal'}>['value']>().toEqualTypeOf<number>();
  expectTypeOf<TermProps['progress']>().toEqualTypeOf<ProgressReport | null>();
  expectTypeOf<TermProps['onProgress']>().toEqualTypeOf<(event: SessionProgressEvent) => void>();
  expectTypeOf<TermProps['progressHandle']>().toEqualTypeOf<ProgressHandle | null | undefined>();
  expectTypeOf<session['progress']>().toEqualTypeOf<ProgressReport | null>();
  expectTypeOf<TabProps['progress']>().toEqualTypeOf<TabProgress | null | undefined>();
  expectTypeOf<ITab['progress']>().toEqualTypeOf<TabProps['progress']>();
  // @ts-expect-error Progress states are closed over the supported OSC states.
  expectTypeOf({kind: 'unknown'} as const).toExtend<ProgressReport>();
  // @ts-expect-error A normal report always carries its percentage.
  expectTypeOf({kind: 'normal'} as const).toExtend<ProgressReport>();
  // @ts-expect-error Even sessions without a report must explicitly carry null.
  expectTypeOf<Omit<session, 'progress'>>().toExtend<session>();
});
