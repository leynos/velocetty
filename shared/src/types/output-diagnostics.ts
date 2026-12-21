/** @file Type-only configuration shared by independent output diagnostics adapters. */
export type OutputDiagnosticsEnvironment = Readonly<Record<string, string | undefined>>;
export type OutputDiagnosticsConfig = {debugEnabled: boolean};
