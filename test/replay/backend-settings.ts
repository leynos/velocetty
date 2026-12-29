/**
 * @file Resolve renderer options shared by replay seeding and Electron launch.
 * cli.ts uses these values for the seed and replay-profile.ts consumes the
 * matching Chromium arguments so one backend choice controls both boundaries.
 */
export type ReplayBackend = 'canvas' | 'dom' | 'webgl';
export type ReplayBackendSettings = Readonly<{
  chromiumArgs: readonly string[];
  webGLRenderer: boolean;
}>;

const settings = {
  canvas: {chromiumArgs: ['--use-angle=swiftshader'], webGLRenderer: false},
  dom: {chromiumArgs: ['--disable-gpu'], webGLRenderer: false},
  webgl: {chromiumArgs: ['--use-angle=swiftshader'], webGLRenderer: true}
} as const satisfies Record<ReplayBackend, ReplayBackendSettings>;

/** Example: replayBackendSettings('dom') disables GPU and seeds the DOM renderer. */
export function replayBackendSettings(backend: ReplayBackend): ReplayBackendSettings {
  return settings[backend];
}
