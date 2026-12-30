/**
 * @file Establish the disposable shell writer handshake through injected ports.
 * It starts and confirms the shell-side writer loop using file and wait
 * operations; `pty-session.ts` calls it before preparing terminal delivery.
 */
import path from 'node:path';
import type {Page} from 'playwright';
import {files} from './protocol';
import type {PtyFiles} from './pty-files';
import type {PtyTimeouts, PtyWaitPorts} from './pty-options';

// A PTY can regain output processing after the handshake. Set the mode
// for each request, before either writer can expand LF into CRLF.
export const writerLoop = [
  'while true; do',
  `if test -f "$HOME/${files.go}"; then`,
  'stty -echo -opost || break;',
  `if test -f "$HOME/${files.requests}"; then`,
  '"$HOME/bun" --no-install "$HOME/writer.ts";',
  `else cat "$HOME/${files.block}"; fi;`,
  `rm "$HOME/${files.go}"; fi;`,
  'sleep 0.02; done'
].join(' ');

/** Example: establishHandshake({page, home, io, waits, timeouts}) starts a writer-ready Bash loop. */
export async function establishHandshake({
  page,
  home,
  io,
  waits,
  timeouts
}: Readonly<{page: Page; home: string; io: PtyFiles; waits: PtyWaitPorts; timeouts: PtyTimeouts}>) {
  await waits.rendererReady(page, timeouts.rendererReadyMs);
  await page.locator('.xterm').first().click();
  await io.copyFile(new URL('writer.ts', import.meta.url), path.join(home, 'writer.ts'));
  await io.copyFile(new URL('protocol.ts', import.meta.url), path.join(home, 'protocol.ts'));
  await io.copyFile(new URL('schedule.ts', import.meta.url), path.join(home, 'schedule.ts'));
  await io.symlink(io.executablePath, path.join(home, 'bun'));
  await page.keyboard.insertText(writerLoop);
  await page.keyboard.press('Enter');
  await io.writeFile(path.join(home, files.block), 'BAUD-PROBE');
  await io.writeFile(path.join(home, files.go), '');
  await waits.condition(
    async () => !(await io.exists(path.join(home, files.go))),
    timeouts.handshakeMs,
    'PTY handshake timed out'
  );
}
