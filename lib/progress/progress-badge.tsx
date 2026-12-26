/** @file Render a text-first, accessible OSC progress indicator for a pane or tab. */
import type {ProgressReport} from '@shared/types/progress';
import {useTranslation} from '../hooks/use-translation';
import type {TabProgress} from './progress-state';
import * as styles from './progress-badge.module.css';

type Props = Readonly<{
  progress: ProgressReport | TabProgress | null;
  placement: 'tab' | 'pane';
}>;

/** Example: <ProgressBadge progress={{kind: 'normal', value: 35}} placement="pane" /> shows 35%. */
export function ProgressBadge({progress, placement}: Props) {
  const t = useTranslation();
  if (!progress) return null;
  const shortLabels = {
    normal: '',
    error: t('progressErrorShort'),
    paused: t('progressPausedShort'),
    indeterminate: t('progressIndeterminateShort')
  };
  const statusLabels = {
    normal: t('progressNormal'),
    error: t('progressError'),
    paused: t('progressPaused'),
    indeterminate: t('progressIndeterminate')
  };
  const visible = progress.kind === 'normal' ? `${progress.value}%` : shortLabels[progress.kind];
  const status =
    progress.kind === 'normal' ? `${statusLabels.normal}: ${progress.value}%` : statusLabels[progress.kind];
  const label =
    'paneCount' in progress && progress.paneCount > 1
      ? `${status}; ${progress.reportedCount} of ${progress.paneCount} ${t('progressPanes')}`
      : status;
  return (
    <output
      aria-label={label}
      aria-live="polite"
      className={`${styles.badge} ${placement === 'pane' ? styles.pane : styles.tab}`}
      data-state={progress.kind}
      title={label}
    >
      {visible}
    </output>
  );
}
