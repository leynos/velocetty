/** @file Share terminal preload channels with the packaged main process via sync-shared-schema. */
export const windowChannels = {
  bootstrap: 'window:bootstrap',
  bell: 'window:bell',
  inspectOpenPath: 'window:inspectOpenPath',
  openPermittedPath: 'window:openPermittedPath'
} as const;
