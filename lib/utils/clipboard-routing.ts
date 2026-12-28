/** @file Resolve one session-bound paste or copy a selection through the main process. */
import {errorCategory} from './renderer-diagnostics';

export type ClipboardReadPorts = Readonly<{
  readFileArguments: () => Promise<string | null>;
}>;

/** Example: readPastePayload(ports) yields empty text after a refusal without a second clipboard read. */
export const readPastePayload = async (ports: ClipboardReadPorts): Promise<string> => {
  try {
    return (await ports.readFileArguments()) ?? '';
  } catch (error) {
    console.warn('Failed to read copied files from the clipboard.', {category: errorCategory(error)});
    return '';
  }
};

/**
 * Writes `text` to the clipboard, logging rather than rejecting on failure.
 *
 * Example:
 * - `copyText(writeText, 'hello')` resolves even when `writeText` rejects.
 */
export const copyText = async (writeText: (text: string) => Promise<void>, text: string): Promise<void> => {
  try {
    await writeText(text);
  } catch (error) {
    console.warn('Failed to copy the selection to the clipboard.', {category: errorCategory(error)});
  }
};
