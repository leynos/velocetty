/**
 * @file Present one time-limited clipboard decision in its requesting pane.
 * Term supplies the renderer timer. The policy separately limits repeated prompts.
 */
import type {ClipboardConsentDecision} from './osc52-types';
type RequestingPane = Readonly<{container: HTMLElement | null; isActive: () => boolean}>;

function canAsk({container, isActive}: RequestingPane) {
  return Boolean(container?.isConnected) && isActive();
}

type PromptTimer = Readonly<{schedule: (deny: () => void, delay: number) => () => void}>;

/**
 * Example: `createClipboardPresenter(timer, 10_000)` expires an unanswered
 * decision through the supplied timer without owning the timeout policy.
 */
export function createClipboardPresenter(timer: PromptTimer, expiryMs: number) {
  return async (source: RequestingPane, signal: AbortSignal): Promise<ClipboardConsentDecision> => {
    const {container} = source;
    if (!container || !canAsk(source)) return false;
    if (signal.aborted) return false;
    return presentDecision(container, source, signal, {clock: timer, expiryMs});
  };
}

function restoreFocus(source: RequestingPane, previous: Element | null) {
  const view = source.container?.ownerDocument.defaultView;
  if (!view || !(previous instanceof view.HTMLElement)) return;
  if (source.container.contains(previous) && canAsk(source)) previous.focus({preventScroll: true});
}

function presentDecision(
  container: HTMLElement,
  source: RequestingPane,
  signal: AbortSignal,
  {clock, expiryMs}: Readonly<{clock: PromptTimer; expiryMs: number}>
): Promise<ClipboardConsentDecision> {
  const document = container.ownerDocument;
  return new Promise<ClipboardConsentDecision>((resolve) => {
    const previous = document.activeElement;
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
    const expire = () => finish('prompt-expired');
    const fail = () => finish('prompt-failed');
    function finish(decision: ClipboardConsentDecision) {
      cancelExpiry();
      signal.removeEventListener('abort', deny);
      const ownedFocus = dialog.contains(document.activeElement);
      dialog.remove();
      // Never reclaim focus after the user has moved to another control or pane.
      if (ownedFocus) restoreFocus(source, previous);
      resolve(decision === true ? canAsk(source) : decision);
    }
    const cancelExpiry = clock.schedule(expire, expiryMs);
    refuse.addEventListener('click', deny);
    approve.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', deny);
    signal.addEventListener('abort', deny, {once: true});
    try {
      dialog.show();
    } catch {
      fail();
    }
  });
}
