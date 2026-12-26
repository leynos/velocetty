/** @file Define serializable per-session progress reported by terminal programs. */

/** A program's current report; missing progress is represented by `null`. */
export type ProgressReport =
  | Readonly<{kind: 'normal'; value: number}>
  | Readonly<{kind: 'error'}>
  | Readonly<{kind: 'indeterminate'}>
  | Readonly<{kind: 'paused'}>;

/** Routes one terminal's report through the renderer session boundary. */
export type SessionProgressEvent = Readonly<{uid: string; report: ProgressReport | null}>;
