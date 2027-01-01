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
  application: 'Use & for the application root. Custom CSS is already scoped to #hyper.'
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

function isComment({previous, state, next}: {previous: LexState; state: LexState; next: string}) {
  if (['comment', 'comment-star'].includes(previous)) return true;
  return state === 'comment' || (state === 'slash' && next === '*');
}

/** Skip comment text without joining identifiers before scanning the sheet. */
function* significantUnits(css: string) {
  let state: LexState = 'normal';
  for (let index = 0; index < css.length; index++) {
    const previous: LexState = state;
    state = stepLexState(previous, css, index);
    if (isComment({previous, state, next: css[index + 1]})) continue;
    yield {index, unit: css[index], structural: previous === 'normal' && state === 'normal'};
  }
}

/** Only a declaration can discard the space before its first colon.
 * For example, the next opening brace preserves the combinator in `.tab_tab :hover {`.
 */
function declarationColons(units: ReturnType<typeof significantUnits>) {
  const positions = new Set<number>();
  let firstColon: number | undefined;
  for (const {index, structural, unit} of units) {
    if (!structural) continue;
    if (unit === ':') firstColon ??= index;
    if (!'{};'.includes(unit)) continue;
    if (unit !== '{' && firstColon !== undefined) positions.add(firstColon);
    firstColon = undefined;
  }
  return positions;
}

function layoutAt({unit, structural, index}: {unit: string; structural: boolean; index: number}, colons: Set<number>) {
  if (!structural) return {space: false, trimBefore: false, trimAfter: false};
  return {
    space: ' \t\r\n\f'.includes(unit),
    trimBefore: colons.has(index) || '{};,'.includes(unit),
    trimAfter: '{};,:'.includes(unit)
  };
}

/** Preserve descendant combinators and literal text while ignoring layout around delimiters. */
function* comparisonUnits(css: string) {
  const colons = declarationColons(significantUnits(css));
  let pendingSpace = false;
  let afterDelimiter = true;
  for (const token of significantUnits(css)) {
    const layout = layoutAt(token, colons);
    if (layout.space) {
      pendingSpace = !afterDelimiter;
      continue;
    }
    const prefix = pendingSpace && !layout.trimBefore ? ' ' : '';
    yield {...token, text: prefix + token.unit};
    pendingSpace = false;
    afterDelimiter = layout.trimAfter;
  }
}

function endsFragment({fragment, unit, structural}: {fragment: string; unit: string; structural: boolean}) {
  if (!structural) return false;
  if (unit === '}') return true;
  if (![';', '{'].includes(unit)) return false;
  return fragment.trimStart().startsWith('@');
}

function retiredTokenOffsets(tokens: ReturnType<typeof scanClassTokens>) {
  const retired = tokens.filter(({name}) => retiredByName.has(name));
  return new Map(retired.map(({start, name}) => [start, name]));
}

/** Preserve source offsets and count unchanged fragments independently of comments. */
function retiredFragments(css: string) {
  return groupFragments(comparisonUnits(css), retiredTokenOffsets(scanClassTokens(css)));
}

function* groupFragments(units: ReturnType<typeof comparisonUnits>, tokens: Map<number, string>) {
  const names = new Set<string>();
  let fragment = '';
  for (const {index, structural, unit, text} of units) {
    const name = tokens.get(index);
    if (name) names.add(name);
    fragment += text;
    if (!endsFragment({fragment, unit, structural})) continue;
    if (names.size > 0) yield {fragment: fragment.trim(), hooks: [...names]};
    names.clear();
    fragment = '';
  }
  if (names.size > 0) yield {fragment: fragment.trim(), hooks: [...names]};
}

function consumeFragment(remaining: Map<string, number>, {fragment}: {fragment: string}) {
  const count = remaining.get(fragment);
  if (!count) return false;
  remaining.set(fragment, count - 1);
  return true;
}

function countFragments(fragments: ReturnType<typeof retiredFragments>) {
  const remaining = new Map<string, number>();
  for (const {fragment} of fragments) {
    remaining.set(fragment, (remaining.get(fragment) ?? 0) + 1);
  }
  return remaining;
}

/**
 * Match unchanged fragments once each, regardless of their order.
 * Example: replacing a red .tab_tab rule with a blue one introduces tab_tab,
 * as does appending a second copy of the red rule.
 */
export function introducedHooks(before: string, after: string) {
  if (before === after) return [];
  const remaining = countFragments(retiredFragments(before));
  const added = new Set<string>();
  for (const item of retiredFragments(after)) {
    if (consumeFragment(remaining, item)) continue;
    for (const hook of item.hooks) added.add(hook);
  }
  return [...added];
}
