/** @file Names the stable custom-CSS hooks and the Hyper classes retired by CSS Modules. */
import {scanClassTokens, stepLexState, type LexState} from './css-class-tokens';

/** A selector Velocetty promises to retain for user and plugin CSS. */
export type SupportedStyleHook = {readonly selector: string; readonly description: string};

/** Group of retired Hyper selectors, used to give one actionable migration path. */
export type RetiredHookGroup =
  | 'header'
  | 'tab'
  | 'tab-strip'
  | 'split-pane'
  | 'terminal-layout'
  | 'notification'
  | 'application';

/** A former Hyper class and the guidance shown when custom CSS uses it. */
export type RetiredStyleHook = {
  readonly className: string;
  readonly group: RetiredHookGroup;
  readonly guidance: string;
};

/** The first lexical occurrence of a retired class in one stylesheet. */
export type RetiredHookFinding = {readonly hook: RetiredStyleHook; readonly firstStart: number};

export const SUPPORTED_STYLE_HOOKS: readonly SupportedStyleHook[] = [
  {selector: '#hyper', description: 'Application root'},
  {selector: '.fullScreen', description: 'Full-screen window state'},
  {selector: '.term_fit', description: 'Terminal sizing surface'},
  {selector: '.term_term', description: 'Terminal container'},
  {selector: '.term_active', description: 'Active terminal'},
  {selector: '.term_wrapper', description: 'Terminal wrapper'}
];

const guidanceByGroup: Record<RetiredHookGroup, string> = {
  header: 'No supported header replacement is available until the vertical tab rail and its decoration API.',
  tab: 'No supported tab replacement is available until the vertical tab rail and its decoration API.',
  'tab-strip': 'No supported tab-strip replacement is available until the vertical tab rail and its decoration API.',
  'split-pane': 'Use the supported .term_* hooks for terminal pane styling.',
  'terminal-layout': 'Use the supported .term_* hooks for terminal styling.',
  notification: 'No supported notification selector replaces this class.',
  application: 'Use #hyper to scope application-level styles.'
};

const namesByGroup: Record<RetiredHookGroup, readonly string[]> = {
  header: [
    'header_appTitle',
    'header_closeWindow',
    'header_closeWindowLeft',
    'header_hamburgerMenuLeft',
    'header_hamburgerMenuRight',
    'header_header',
    'header_headerRounded',
    'header_maximizeWindowLeft',
    'header_minimizeWindowLeft',
    'header_shape',
    'header_windowControls',
    'header_windowControlsLeft',
    'header_windowHeader',
    'header_windowHeaderWithBorder'
  ],
  tab: [
    'new_tab',
    'tab_active',
    'tab_first',
    'tab_firstActive',
    'tab_hasActivity',
    'tab_icon',
    'tab_shape',
    'tab_tab',
    'tab_text',
    'tab_textActive',
    'tab_textInner',
    'tab_textLast'
  ],
  'tab-strip': [
    'tabs_borderShim',
    'tabs_borderShimUndo',
    'tabs_fullScreen',
    'tabs_hidden',
    'tabs_hiddenNav',
    'tabs_list',
    'tabs_nav',
    'tabs_title',
    'tabs_visible'
  ],
  'split-pane': [
    'splitpane_divider',
    'splitpane_pane',
    'splitpane_panes',
    'splitpane_shim',
    'splitpane_panes_horizontal',
    'splitpane_panes_vertical',
    'splitpane_divider_horizontal',
    'splitpane_divider_vertical'
  ],
  'terminal-layout': [
    'terms_termGroup',
    'terms_termGroupActive',
    'terms_terms',
    'terms_termsNotShifted',
    'terms_termsShifted'
  ],
  notification: ['notification_dismissLink', 'notification_indicator', 'notifications_view'],
  application: ['hyper_main', 'hyper_mainRounded']
};

const groups: readonly RetiredHookGroup[] = [
  'header',
  'tab',
  'tab-strip',
  'split-pane',
  'terminal-layout',
  'notification',
  'application'
];

/** The 53 class names the 1.4.17 CSS Modules migration retired. */
export const RETIRED_STYLE_HOOKS: readonly RetiredStyleHook[] = groups.flatMap((group) =>
  namesByGroup[group].map((className) => ({
    className,
    group,
    guidance: guidanceByGroup[group]
  }))
);

const retiredByName = new Map(RETIRED_STYLE_HOOKS.map((hook) => [hook.className, hook]));

/** Finds each retired class once, in source order; `.tab_tabTab` is not `.tab_tab`. */
export function findRetiredStyleHooks(css: string): readonly RetiredHookFinding[] {
  const findings: RetiredHookFinding[] = [];
  const reported = new Set<string>();
  for (const token of scanClassTokens(css)) {
    const hook = retiredByName.get(token.name);
    if (!hook || reported.has(token.name)) continue;
    reported.add(token.name);
    findings.push({hook, firstStart: token.start});
  }
  return findings;
}

/** Skip comment text without joining identifiers before scanning the sheet. */
function* significantUnits(css: string) {
  let state: LexState = 'normal';
  for (let index = 0; index < css.length; index++) {
    const previous: LexState = state;
    state = stepLexState(previous, css, index);
    if (previous === 'comment' || previous === 'comment-star') continue;
    if (state === 'comment') continue;
    if (state === 'slash' && css[index + 1] === '*') continue;
    yield {index, structural: previous === 'normal' && state === 'normal'};
  }
}

/** Preserve descendant combinators and literal text while ignoring layout around delimiters. */
function* comparisonUnits(css: string) {
  let pendingSpace = false;
  let afterDelimiter = true;
  for (const {index, structural} of significantUnits(css)) {
    const unit = css[index];
    if (structural && ' \t\r\n\f'.includes(unit)) {
      pendingSpace = !afterDelimiter;
      continue;
    }
    const beforeDelimiter = structural && '{};,'.includes(unit);
    const prefix = pendingSpace && !beforeDelimiter ? ' ' : '';
    yield {index, structural, unit, text: prefix + unit};
    pendingSpace = false;
    afterDelimiter = structural && '{};,:'.includes(unit);
  }
}

function endsFragment(fragment: string, unit: string) {
  if (unit === '}') return true;
  if (unit !== ';' && unit !== '{') return false;
  return fragment.trimStart().startsWith('@');
}

/** Preserve source offsets and count unchanged fragments independently of comments. */
function* retiredFragments(css: string) {
  const tokens = new Map(scanClassTokens(css).map(({start, name}) => [start, name]));
  const names = new Set<string>();
  let fragment = '';
  for (const {index, structural, unit, text} of comparisonUnits(css)) {
    const name = tokens.get(index);
    if (name && retiredByName.has(name)) names.add(name);
    fragment += text;
    if (!structural || !endsFragment(fragment, unit)) continue;
    if (names.size > 0) yield {fragment: fragment.trim(), hooks: [...names]};
    names.clear();
    fragment = '';
  }
  if (names.size > 0) yield {fragment: fragment.trim(), hooks: [...names]};
}

/**
 * Match unchanged fragments once each, regardless of their order.
 * Example: replacing a red .tab_tab rule with a blue one introduces tab_tab,
 * as does appending a second copy of the red rule.
 */
export function introducedHooks(before: string, after: string) {
  if (before === after) return [];
  const remaining = new Map<string, number>();
  for (const {fragment} of retiredFragments(before)) {
    remaining.set(fragment, (remaining.get(fragment) ?? 0) + 1);
  }
  const added = new Set<string>();
  for (const {fragment, hooks} of retiredFragments(after)) {
    const count = remaining.get(fragment) ?? 0;
    if (count > 0) remaining.set(fragment, count - 1);
    else for (const hook of hooks) added.add(hook);
  }
  return [...added];
}
