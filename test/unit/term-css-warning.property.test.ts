/**
 * @file Compare the custom CSS policy and reporter with generated configuration histories.
 *
 * Independent reporters must observe their own transitions even if their
 * configurations are applied in an interleaved order through one notifier.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {hasInertTermCss, type TermCssConfig} from '../../app/config/custom-css/advisory-policy';
import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const PROPERTY_OPTIONS = {numRuns: fastCheckRunCount(), seed: 20_261_228} as const;
const value = fc.oneof(fc.string(), fc.constantFrom('', ' \t', '\u00A0\n', '/* comment */'));
const override = fc.record({termCSS: fc.option(value, {nil: undefined})});
const profiles = fc.array(fc.record({config: override}), {maxLength: 5});
const configuration = fc.record({termCSS: value, profiles});

test('the root finding matches trimmed non-empty text', () => {
  fc.assert(
    fc.property(value, (termCSS) => {
      expect(hasInertTermCss({termCSS})).toBe(termCSS.trim().length > 0);
    }),
    PROPERTY_OPTIONS
  );
});

test('the profile finding requires at least one non-empty override', () => {
  fc.assert(
    fc.property(profiles, (entries) => {
      const nonempty = entries.some(({config}) => (config.termCSS ?? '').trim().length > 0);
      expect(hasInertTermCss({termCSS: '', profiles: entries})).toBe(nonempty);
    }),
    PROPERTY_OPTIONS
  );
});

function risingEdges(history: TermCssConfig[]) {
  const findings = history.map((config) => hasInertTermCss(config));
  return findings.filter((active, index) => active && !findings[index - 1]).length;
}

test('each reporter warns once per rising edge of its own configuration history', () => {
  const event = fc.record({source: fc.constantFrom('first', 'second'), config: configuration});
  fc.assert(
    fc.property(fc.array(event, {maxLength: 24}), (events) => {
      const reporters = {
        first: createCustomCssAdvisoryReporter(),
        second: createCustomCssAdvisoryReporter()
      };
      const notified: string[] = [];
      for (const {source, config} of events) {
        if (reporters[source].reportConfig(config) !== undefined) notified.push(source);
      }
      for (const key of ['first', 'second']) {
        const history = events.filter(({source}) => source === key).map(({config}) => config);
        expect(notified.filter((source) => source === key)).toHaveLength(risingEdges(history));
      }
    }),
    PROPERTY_OPTIONS
  );
});

function expectedNames(last: readonly string[], next: readonly string[]) {
  const changed = last.length !== next.length || next.some((name, i) => name !== last[i]);
  return changed && next.length > 0 ? next : undefined;
}

test('legacy and plug-in findings rearm independently across changes, removal and reload', () => {
  const event = fc.record({
    source: fc.constantFrom('legacy', 'first', 'second'),
    names: fc.array(fc.constantFrom('tab_tab', 'header_header', 'term_term'), {maxLength: 5}),
    unload: fc.boolean()
  });
  fc.assert(
    fc.property(fc.array(event, {minLength: 1, maxLength: 40}), (history) => {
      const reporter = createCustomCssAdvisoryReporter();
      const previous = new Map<string, readonly string[]>();
      for (const {source, names, unload} of history) {
        if (unload && source !== 'legacy') {
          reporter.forgetPlugin(source);
          previous.delete(source);
          continue;
        }
        const unique = [...new Set(names)].toSorted();
        const last = previous.get(source) ?? [];
        const decision =
          source === 'legacy' ? reporter.reportLegacy(unique) : reporter.reportPluginHooks(source, names);
        expect(decision?.names).toEqual(expectedNames(last, unique));
        previous.set(source, unique);
      }
    }),
    PROPERTY_OPTIONS
  );
});
