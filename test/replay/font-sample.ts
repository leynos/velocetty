/**
 * @file Separate the read-only font query from its temporary DOM command.
 * browser-fonts.ts supplies the terminal style. The command owns the temporary node and CDP session through failures.
 */
import type {Page} from 'playwright';

export type FontOptions = Readonly<{
  fontFamily: string;
  fontSize: number;
  text?: string | undefined;
  style?: 'normal' | 'italic' | 'bold' | undefined;
}>;
export type PlatformFont = Readonly<{
  postScriptName: string;
  familyName: string;
  isCustomFont: boolean;
  glyphCount: number;
}>;

export type FontSamplePageEvaluator = Page['evaluate'];

export type FontSampleCdpSession = Readonly<{
  enableDom: () => Promise<void>;
  enableCss: () => Promise<void>;
  getDocument: () => Promise<{root: {nodeId: number}}>;
  querySelector: (rootNodeId: number, selector: string) => Promise<{nodeId: number}>;
  getPlatformFonts: (nodeId: number) => Promise<{fonts: PlatformFont[]}>;
  detach: () => Promise<void>;
}>;

const SAMPLE_ID = 'baud-font-sample';
const SAMPLE_SELECTOR = `#${SAMPLE_ID}`;

/** Read fonts from an existing sample without changing page state.
 *
 * @param evaluate - Injected read-only page evaluator.
 * @param session - Injected CDP font-inspection port.
 * @returns The platform fonts used to draw the mounted sample.
 *
 * @example
 * queryPlatformFonts(evaluate, session); // returns the font usage for the sample
 */
export async function queryPlatformFonts(
  evaluate: FontSamplePageEvaluator,
  session: FontSampleCdpSession
): Promise<PlatformFont[]> {
  const isMounted = await evaluate(({id}: {id: string}) => document.querySelector(`#${id}`) !== null, {id: SAMPLE_ID});
  if (!isMounted) throw new Error('Font sample is not mounted.');

  const {root} = await session.getDocument();
  const {nodeId} = await session.querySelector(root.nodeId, SAMPLE_SELECTOR);
  if (!nodeId) throw new Error('Font sample is missing from the CDP document.');
  const {fonts} = await session.getPlatformFonts(nodeId);
  return fonts;
}

type MountFontSample = FontOptions & Readonly<{id: string}>;
type RemoveFontSample = Readonly<{id: string}>;

function mountFontSample(command: MountFontSample): boolean {
  if (document.querySelector(`#${command.id}`)) return false;
  const sample = document.createElement('span');
  sample.id = command.id;
  sample.textContent = command.text ?? 'READY UTF-8: é🦀';
  Object.assign(sample.style, {
    position: 'fixed',
    opacity: '0',
    fontFamily: command.fontFamily,
    fontStyle: command.style === 'italic' ? 'italic' : 'normal',
    fontWeight: command.style === 'bold' ? 'bold' : 'normal',
    fontSize: `${command.fontSize}px`
  });
  document.body.append(sample);
  return true;
}

function waitForFonts(): Promise<void> {
  return document.fonts.ready.then(() => {});
}

function removeFontSample(command: RemoveFontSample): void {
  document.querySelector(`#${command.id}`)?.remove();
}

export type FontSampleCommand = Readonly<{
  evaluate: FontSamplePageEvaluator;
  createSession: () => Promise<FontSampleCdpSession>;
  fontOptions: FontOptions;
  reportCleanupFailure?: (failures: readonly unknown[]) => void;
}>;

async function captureCleanupFailure(operation: () => Promise<void>, failures: unknown[]): Promise<void> {
  try {
    await operation();
  } catch (error) {
    failures.push(error);
  }
}

function finishCleanup(
  failures: readonly unknown[],
  operationFailed: boolean,
  reportFailure: (cleanupFailures: readonly unknown[]) => void
): void {
  if (failures.length === 0) return;
  if (operationFailed) {
    try {
      reportFailure(failures);
    } catch {
      // Cleanup reporting must not replace the query or mount failure.
    }
    return;
  }
  if (failures.length === 1) throw failures[0];
  throw new AggregateError(failures, 'Font sample cleanup failed.');
}

type CleanupInput = Readonly<{
  evaluate: FontSamplePageEvaluator;
  session: FontSampleCdpSession | undefined;
  sampleMounted: boolean;
  operationFailed: boolean;
  reportFailure: (failures: readonly unknown[]) => void;
}>;

async function cleanupFontSample(input: CleanupInput): Promise<void> {
  const failures: unknown[] = [];
  const {session} = input;
  if (input.sampleMounted) {
    await captureCleanupFailure(() => input.evaluate(removeFontSample, {id: SAMPLE_ID}), failures);
  }
  if (session) await captureCleanupFailure(() => session.detach(), failures);
  finishCleanup(failures, input.operationFailed, input.reportFailure);
}

/** Mount the glyph sample, inspect it, and remove it even when inspection fails.
 *
 * @param command - Injected page and CDP dependencies plus terminal font options.
 * @returns The platform fonts reported for the temporary sample.
 *
 * @example
 * withFontSample(command); // mounts, queries, then removes the sample
 */
export async function withFontSample(command: FontSampleCommand): Promise<PlatformFont[]> {
  let session: FontSampleCdpSession | undefined;
  let sampleMounted = false;
  let operationFailed = false;

  try {
    sampleMounted = await command.evaluate(mountFontSample, {id: SAMPLE_ID, ...command.fontOptions});
    if (!sampleMounted) throw new Error('Font sample is already mounted.');
    await command.evaluate(waitForFonts);
    session = await command.createSession();
    await session.enableDom();
    await session.enableCss();
    return await queryPlatformFonts(command.evaluate, session);
  } catch (error) {
    operationFailed = true;
    throw error;
  } finally {
    await cleanupFontSample({
      evaluate: command.evaluate,
      session,
      sampleMounted,
      operationFailed,
      reportFailure: command.reportCleanupFailure ?? reportCleanupFailure
    });
  }
}

/** Adapt Playwright's page and CDP session to the narrow font-inspection ports. */
export function createFontSampleEvaluator(page: Page): FontSamplePageEvaluator {
  // SAFETY: Binding preserves every overloaded `Page.evaluate` signature and
  // keeps its Playwright page receiver attached to the injected evaluator.
  return page.evaluate.bind(page) as FontSamplePageEvaluator;
}

/** Build the CDP port used by `queryPlatformFonts` from a real Playwright page. */
export async function createFontSampleSession(page: Page): Promise<FontSampleCdpSession> {
  const session = await page.context().newCDPSession(page);
  return {
    enableDom: async () => {
      await session.send('DOM.enable');
    },
    enableCss: async () => {
      await session.send('CSS.enable');
    },
    getDocument: () => session.send('DOM.getDocument'),
    querySelector: (rootNodeId, selector) => session.send('DOM.querySelector', {nodeId: rootNodeId, selector}),
    getPlatformFonts: (nodeId) => session.send('CSS.getPlatformFontsForNode', {nodeId}),
    detach: () => session.detach()
  };
}

function reportCleanupFailure(failures: readonly unknown[]): void {
  console.warn(
    `Font sample cleanup failed after a primary operation error (${failures.length} cleanup error(s)).`,
    failures
  );
}
