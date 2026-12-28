/** @file Names the stable custom-CSS hooks and the Hyper classes retired by CSS Modules. */
import {scanClassTokens} from './css-class-tokens';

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

/** Example: two appended .tab_tab rules count twice for decorator attribution. */
export function retiredHookCounts(css: string) {
  const counts = new Map<string, number>();
  for (const {name} of scanClassTokens(css)) {
    if (retiredByName.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}
