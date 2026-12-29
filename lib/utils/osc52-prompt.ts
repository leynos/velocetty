/**
 * @file Present one time-limited clipboard decision in its requesting pane.
 * Term supplies the renderer timer. The policy separately limits repeated prompts.
 */
type RequestingPane = Readonly<{container: HTMLElement | null; isActive: () => boolean}>;

function canAsk({container, isActive}: RequestingPane) {
  return Boolean(container?.isConnected) && isActive();
}

type PromptTimer = Readonly<{schedule: (deny: () => void, delay: number) => () => void}>;

/** Example: closing the requesting pane aborts its prompt and resolves to false. */
export function createClipboardPresenter(timer: PromptTimer) {
  let pending = false;
  return async (source: RequestingPane, signal: AbortSignal) => {
    const {container} = source;
    if (!container || !canAsk(source)) return false;
    if (pending || signal.aborted) return false;
    pending = true;
    try {
      return await presentDecision(container, source, signal, timer);
    } finally {
      pending = false;
    }
  };
}

function presentDecision(container: HTMLElement, source: RequestingPane, signal: AbortSignal, clock: PromptTimer) {
  const document = container.ownerDocument;
  return new Promise<boolean>((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.dataset.osc52 = '';
    const question = document.createElement('p');
    question.textContent = 'Send your clipboard text to the application in this terminal pane?';
    dialog.setAttribute('aria-label', question.textContent);
    dialog.style.zIndex = '3';
    const refuse = document.createElement('button');
    refuse.autofocus = true;
    refuse.textContent = 'Deny';
    const approve = document.createElement('button');
    approve.textContent = 'Send once';
    dialog.append(question, refuse, approve);
    container.append(dialog);
    const deny = () => finish(false);
    function finish(allowed: boolean) {
      cancelExpiry();
      signal.removeEventListener('abort', deny);
      dialog.remove();
      resolve(allowed && canAsk(source));
    }
    const cancelExpiry = clock.schedule(deny, 10_000);
    refuse.addEventListener('click', deny);
    approve.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', deny);
    signal.addEventListener('abort', deny, {once: true});
    try {
      dialog.show();
    } catch {
      deny();
    }
  });
}
