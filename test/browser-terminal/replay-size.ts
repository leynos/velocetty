/** @file Enforce the browser host dimension contract before changing replay state. */
import type {TerminalRequest} from '../../lib/transport';

/** Example: checkSize rejects an open request with zero rows. */
export function checkSize(request: TerminalRequest) {
  if (!('size' in request)) return;
  const {cols, rows} = request.size;
  if (![cols, rows].every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error('Invalid terminal size');
}
