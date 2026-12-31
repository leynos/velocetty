/**
 * @file Render structured custom CSS advisories at notification boundaries.
 * The config warning adapter and the plug-in adapter share this presentation
 * contract so policy and de-duplication code do not own copy or hosting URLs.
 */
import type {CustomCssAdvisory} from './custom-css/hook-advice';

export const CUSTOM_CSS_GUIDE_URL = 'https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css';

export type RenderedCustomCssAdvisory = Readonly<{title: string; body: string}>;

function retiredSelectorMessage(names: readonly string[]) {
  const selectors = names
    .slice(0, 5)
    .map((name) => `.${name}`)
    .join(', ');
  const remaining = names.length > 5 ? ` and ${names.length - 5} more` : '';
  return `Retired CSS selectors: ${selectors}${remaining}.`;
}

/** Example: renderCustomCssAdvisory(configAdvice) returns the existing warning copy. */
export function renderCustomCssAdvisory(
  advisory: CustomCssAdvisory,
  guideUrl: string = CUSTOM_CSS_GUIDE_URL
): RenderedCustomCssAdvisory {
  if (advisory.kind === 'legacy') {
    return {
      title: 'Configuration warning',
      body: `Your configuration uses some deprecated CSS classes (${advisory.names.join(', ')})`
    };
  }
  const messages: string[] = [];
  if (advisory.names.length > 0) messages.push(retiredSelectorMessage(advisory.names));
  if (advisory.kind === 'config' && advisory.inert) messages.push('termCSS has no effect. Move its rules to css.');
  messages.push(`See ${guideUrl}.`);
  return {
    title: advisory.kind === 'config' ? 'Configuration warning' : `Plugin warning: ${advisory.name}`,
    body: messages.join(' ')
  };
}
