/** @file Define CLI failures that are expected and actionable for users. */

/** A user-correctable CLI failure reported without an internal stack trace. */
export class ExpectedFailureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExpectedFailureError';
  }
}
