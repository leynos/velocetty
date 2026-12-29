/** @file Require a fresh, explicit decision before each remote clipboard read. */
/** Example: closing the requesting pane aborts its prompt and resolves to false. */
export function confirmClipboardRead(pane: string, signal: AbortSignal): Promise<boolean> {
  // The consent deadline outlasts the prompt cooldown. Never stack decisions from different panes.
  if (signal.aborted || document.querySelector('dialog[data-osc52]')) return Promise.resolve(false);
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.dataset.osc52 = '';
    const question = document.createElement('p');
    question.textContent = 'Send your clipboard text to the application in terminal pane ' + pane + '?';
    const refuse = document.createElement('button');
    refuse.autofocus = true;
    refuse.textContent = 'Deny';
    const approve = document.createElement('button');
    approve.textContent = 'Send once';
    dialog.append(question, refuse, approve);
    document.body.append(dialog);
    const deny = () => finish(false);
    function finish(allowed: boolean) {
      clearTimeout(timer);
      signal.removeEventListener('abort', deny);
      dialog.remove();
      resolve(allowed);
    }
    const timer = setTimeout(deny, 15_000);
    refuse.addEventListener('click', deny);
    approve.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', deny);
    signal.addEventListener('abort', deny, {once: true});
    try {
      dialog.showModal();
    } catch {
      deny();
    }
  });
}
