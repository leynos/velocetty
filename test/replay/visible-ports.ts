/** @file Compose the browser adapters and calibrated references for a visible replay. */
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
    metadata: typeof metadata;
    picture: typeof picture;
    scale: (page: Page) => Promise<number>;
  }>;
  commands: Readonly<{
    deliver: typeof replayPtyCommands.deliverSchedule;
    readLocale: typeof replayPtyCommands.readShellLocale;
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
    metadata,
    picture,
    scale: (page) => page.evaluate(() => devicePixelRatio)
  },
  commands: {
    deliver: replayPtyCommands.deliverSchedule,
    readLocale: replayPtyCommands.readShellLocale,
    sampleDelivery,
    paint,
    fonts: mountMeasureAndRemoveFontSample
  },
  faults: {corruptCell},
  references: {baseline, fixture, visualEnvironment: referenceVisualEnvironment}
};
