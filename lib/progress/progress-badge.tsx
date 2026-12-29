/**
 * @file Render accessible text for individual panes and tab summaries.
 * term.tsx and tab.tsx render ProgressBadge. When the tab strip is hidden,
 * header.tsx and tabs-component.tsx use SingleTabProgress to keep the
 * summary visible.
 */
import {useEffect, useState} from 'react';
import type {ProgressReport} from '@shared/types/progress';
import {useTranslation} from '../hooks/use-translation';
import type {TabProgress} from './progress-state';
import * as styles from './progress-badge.module.css';

type Props = Readonly<{
  progress: ProgressReport | TabProgress | null;
  placement: 'tab' | 'pane';
}>;

function useClearAnnouncement(progress: Props['progress']) {
  const t = useTranslation();
  const [hasReported, setHasReported] = useState(false);
  useEffect(() => {
    if (progress) setHasReported(true);
  }, [progress]);
  // Keep the same live node mounted when the visual badge disappears.
  const announcement = (
    <span aria-live="polite" aria-atomic="true" className={styles.announcement}>
      {hasReported && !progress ? t('progressCleared') : ''}
    </span>
  );
  return announcement;
}

/** Example: <ProgressBadge progress={{kind: 'normal', value: 35}} placement="pane" /> shows 35%. */
export function ProgressBadge({progress, placement}: Props) {
  const t = useTranslation();
  const announcement = useClearAnnouncement(progress);
  if (!progress) return <>{announcement}</>;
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
  const multiple = 'paneCount' in progress && progress.paneCount > 1;
  const label = multiple
    ? `${status}; ${progress.reportedCount} of ${progress.paneCount} ${t('progressPanes')}`
    : status;
  return (
    <>
      {announcement}
      <output
        aria-label={label}
        aria-live="polite"
        className={`${styles.badge} ${placement === 'pane' ? styles.pane : styles.tab}`}
        data-state={progress.kind}
        title={label}
      >
        {visible}
        {multiple ? ` (${progress.reportedCount}/${progress.paneCount})` : ''}
      </output>
    </>
  );
}

/** Example: show the lone split tab's summary beside its window title. */
export function SingleTabProgress({tabs}: {tabs: readonly {progress?: TabProgress | null}[]}) {
  // Moving the summary to the tab strip must not announce a clear.
  if (tabs.length !== 1) return null;
  const report = tabs[0]?.progress;
  if (report && report.paneCount <= 1) return null;
  return <ProgressBadge placement="tab" progress={report ?? null} />;
}
