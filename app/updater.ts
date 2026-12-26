/**
 * @file Initializes the auto-updater, wires platform-specific update events,
 * and manages update-channel configuration.
 */
// Packages
import electron, {app} from 'electron';
import type {AutoUpdater} from 'electron';

import retry from 'async-retry';
import ms from 'ms';

// Utilities
import autoUpdaterLinux from './auto-updater-linux';
import {getDefaultProfile} from './config';
import {version} from './package.json';
import {getDecoratedConfig} from './plugins';
import type {RendererEvents} from '@shared/types/common';

const {platform} = process;
const isLinux = platform === 'linux';

type LinuxUpdateAvailableArgs = [
  event?: Electron.Event,
  releaseNotes?: string,
  releaseName?: string,
  releaseDate?: Date,
  updateUrl?: string
];

const autoUpdater: AutoUpdater = isLinux ? autoUpdaterLinux : electron.autoUpdater;

const getDecoratedConfigWithRetry = async () => {
  return retry(() => getDecoratedConfig(getDefaultProfile()));
};

const checkForUpdates = async () => {
  const config = await getDecoratedConfigWithRetry();
  if (!config.disableAutoUpdates) {
    autoUpdater.checkForUpdates();
  }
};

let isInit = false;
let isInitializing = false;
// Default to the "stable" update channel
let canaryUpdates = false;
// Guard to ensure autoUpdater error listener is only registered once
let errorListenerRegistered = false;

const buildFeedUrl = (canary: boolean) => {
  const updatePrefix = canary ? 'releases-canary' : 'releases';
  const archSuffix = process.arch === 'arm64' || app.runningUnderARM64Translation ? '_arm64' : '';
  return `https://${updatePrefix}.hyper.is/update/${isLinux ? 'deb' : platform}${archSuffix}/${version}`;
};

/**
 * Checks if the raw config channel value indicates canary updates.
 * Treats undefined and non-'canary' values as stable.
 */
const isCanaryChannel = (raw?: string): boolean => raw === 'canary';

/**
 * Scheduler seam for timer operations.
 * Allows injection of test doubles in unit tests.
 */
interface SchedulerSeam {
  setTimeout: (callback: () => void, delay?: number) => ReturnType<typeof globalThis.setTimeout> | number;
  setInterval: (callback: () => void, delay?: number) => ReturnType<typeof globalThis.setInterval> | number;
}

type UpdateAvailablePayload = RendererEvents['update available'];
export type UpdaterWindow = {
  rpc: {
    emit: (event: 'update available', payload: UpdateAvailablePayload) => void;
    once: (event: 'quit and install', callback: () => void) => void;
  };
  on: (event: 'close', callback: () => void) => void;
};

/**
 * Logger seam for error logging.
 * Allows injection of test doubles in unit tests.
 */
interface LoggerSeam {
  error: (...args: unknown[]) => void;
}

/** Value object carrying the metadata emitted for an available update. */
interface ReleaseInfo {
  readonly releaseNotes: string;
  readonly releaseName: string;
  readonly updateUrl?: string | undefined;
}

/**
 * Options for the updater function.
 */
export interface UpdaterOptions {
  scheduler?: SchedulerSeam;
  logger?: LoggerSeam;
}

async function init(scheduler: SchedulerSeam, logger: LoggerSeam) {
  if (isInitializing) return;
  isInitializing = true;

  try {
    // Only register the error listener once to make retries idempotent
    if (!errorListenerRegistered) {
      autoUpdater.on('error', (err) => {
        logger.error('Error fetching updates', `${err.message} (${err.stack})`);
      });
      errorListenerRegistered = true;
    }

    const config = await getDecoratedConfigWithRetry();

    // Derive canary status for this attempt; do not mutate module state until success
    const attemptIsCanary = isCanaryChannel(config.updateChannel);

    const feedURL = buildFeedUrl(attemptIsCanary);

    autoUpdater.setFeedURL({url: feedURL});

    if (process.env.NODE_ENV !== 'test') {
      scheduler.setTimeout(() => {
        void checkForUpdates().catch((error: unknown) => {
          logger.error('Error checking for updates', error);
        });
      }, ms('10s'));

      scheduler.setInterval(() => {
        void checkForUpdates().catch((error: unknown) => {
          logger.error('Error checking for updates', error);
        });
      }, ms('30m'));
    }

    // Only update module-level state after successful initialization
    canaryUpdates = attemptIsCanary;
    isInit = true;
  } finally {
    isInitializing = false;
  }
}

const updater = (win: UpdaterWindow, options?: UpdaterOptions) => {
  const scheduler = options?.scheduler ?? {
    setTimeout: globalThis.setTimeout,
    setInterval: globalThis.setInterval
  };
  const logger = options?.logger ?? console;

  if (!isInit && !isInitializing) {
    void init(scheduler, logger).catch((error: unknown) => {
      logger.error('Error starting updater', error);
    });
  }

  const {rpc} = win;

  const emitUpdateAvailable = ({releaseNotes, releaseName, updateUrl}: ReleaseInfo) => {
    const releaseUrl = updateUrl || `https://github.com/vercel/hyper/releases/tag/${releaseName}`;
    rpc.emit('update available', {releaseNotes, releaseName, releaseUrl, canInstall: !isLinux});
  };

  /**
   * Electron types `update-available` as a zero-argument event, while our Linux
   * shim emits metadata arguments. Keep a typed zero-arg listener for
   * subscription and parse optional payload args for Linux runtime parity.
   */
  const onLinuxUpdateAvailable = (...args: LinuxUpdateAvailableArgs) => {
    const [_event, releaseNotes = '', releaseNameArg, _releaseDate, updateUrlArg = ''] = args;
    const releaseName = releaseNameArg || version;
    const updateUrl = updateUrlArg || undefined;

    emitUpdateAvailable({releaseNotes, releaseName, updateUrl});
  };

  const onUpdateDownloaded = (
    _ev: Electron.Event,
    releaseNotes: string,
    releaseName: string,
    _date: Date,
    updateUrl: string
  ) => {
    emitUpdateAvailable({releaseNotes, releaseName, updateUrl});
  };

  if (isLinux) {
    autoUpdater.on('update-available', onLinuxUpdateAvailable);
  } else {
    autoUpdater.on('update-downloaded', onUpdateDownloaded);
  }

  rpc.once('quit and install', () => {
    autoUpdater.quitAndInstall();
  });

  app.config.subscribe(() => {
    void (async () => {
      const {updateChannel} = await getDecoratedConfigWithRetry();
      const newUpdateIsCanary = isCanaryChannel(updateChannel);

      if (newUpdateIsCanary !== canaryUpdates) {
        const feedURL = buildFeedUrl(newUpdateIsCanary);

        autoUpdater.setFeedURL({url: feedURL});
        void checkForUpdates().catch((error: unknown) => {
          logger.error('Error checking for updates after channel change', error);
        });

        canaryUpdates = newUpdateIsCanary;
      }
    })().catch((error: unknown) => {
      logger.error('Error handling config change in updater', error);
    });
  });

  win.on('close', () => {
    if (isLinux) {
      autoUpdater.removeListener('update-available', onLinuxUpdateAvailable);
    } else {
      autoUpdater.removeListener('update-downloaded', onUpdateDownloaded);
    }
  });
};

export default updater;
