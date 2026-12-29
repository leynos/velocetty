/**
 * @file Compose browser adapters and calibrated references for the visible replay.
 * The checkpoint pass consumes this port set to connect PTY delivery, visual
 * capture, environment measurement and the pinned baseline and fixture.
 */
import {corruptCell} from './probe';
import {metadata} from './metrics';
import {referenceVisualEnvironment} from './environment-verdict';
import {picture, paint, sampleDelivery} from './presentation';
import {mountMeasureAndRemoveFontSample} from './browser-fonts';
import {replayPtyCommands} from './pty-runtime';
import {electronCheckpointReader} from './checkpoint-read';
import {baseline} from './visible-references';
import {fixture} from './visible-references';
import type {Page} from 'playwright';

export type VisiblePorts = Readonly<{
  reader: Readonly<{
    snapshot: typeof electronCheckpointReader.snapshot;
    paintAndCaptureFrame: typeof electronCheckpointReader.paintAndCaptureFrame;
    contexts: typeof electronCheckpointReader.contexts;
    readLocale: typeof replayPtyCommands.readShellLocale;
    metadata: typeof metadata;
    picture: typeof picture;
    scale: (page: Page) => Promise<number>;
  }>;
  commands: Readonly<{
    deliver: typeof replayPtyCommands.deliverSchedule;
    sampleDelivery: typeof sampleDelivery;
    paint: typeof paint;
    fonts: typeof mountMeasureAndRemoveFontSample;
  }>;
  faults: Readonly<{corruptCell: typeof corruptCell}>;
  references: Readonly<{
    baseline: typeof baseline;
    fixture: typeof fixture;
    visualEnvironment: typeof referenceVisualEnvironment;
  }>;
}>;

export const visiblePorts: VisiblePorts = {
  reader: {
    snapshot: electronCheckpointReader.snapshot,
    paintAndCaptureFrame: electronCheckpointReader.paintAndCaptureFrame,
    contexts: electronCheckpointReader.contexts,
    readLocale: replayPtyCommands.readShellLocale,
    metadata,
    picture,
    scale: (page) => page.evaluate(() => devicePixelRatio)
  },
  commands: {
    deliver: replayPtyCommands.deliverSchedule,
    sampleDelivery,
    paint,
    fonts: mountMeasureAndRemoveFontSample
  },
  faults: {corruptCell},
  references: {baseline, fixture, visualEnvironment: referenceVisualEnvironment}
};
