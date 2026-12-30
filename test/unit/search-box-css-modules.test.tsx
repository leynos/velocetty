/**
 * @file Exercises SearchResultsCount display states, SearchNavigation button
 * labels and callbacks, and SearchBox label-threading for all eight i18n props.
 *
 * Invariants:
 * - SearchResultsCount must show empty content, the noResultsLabel, or an
 *   "X of Y" counter depending on the results prop.
 * - SearchNavigation must apply the correct title to each directional button
 *   and invoke the matching callback when clicked.
 * - SearchBox must wire all eight label props to the expected DOM attributes so
 *   that TranslatedSearchBox (which injects labels from useTranslation) produces
 *   a correctly annotated search widget for every supported locale.
 *
 * Cross-links:
 * - Component: `lib/components/search-box.tsx`
 * - Translation wrapper: `lib/components/term.tsx` (TranslatedSearchBox)
 * - Translation hook: `lib/hooks/use-translation.ts`
 */
import React, {act} from 'react';
import type {Root} from 'react-dom/client';

import {expect, test} from 'bun:test';

import {setupHappyDom} from '../testUtils/happy-dom';
import {pollForElement} from '../testUtils/poll-for';
import {waitFor} from '../testUtils/wait-for';

import type {SearchBoxProps} from '../../typings/hyper';
type SearchBoxComponent = React.ComponentType<SearchBoxProps>;

let searchBoxModuleInstanceCounter = 0;

/**
 * Loads a fresh SearchBox module instance for each test render.
 *
 * Bun's module mocks are process-global across concurrent test files. This
 * suite exercises the real SearchBox component, while other suites may mock
 * the same import path. A cache-busting query string keeps this suite isolated
 * from those external mocks and from any cached module state.
 */
const loadSearchBoxComponent = async (): Promise<SearchBoxComponent> => {
  searchBoxModuleInstanceCounter += 1;
  const {default: SearchBoxComponent} = await import(
    `../../lib/components/search-box.tsx?search_box_css_modules=${searchBoxModuleInstanceCounter}`
  );
  return SearchBoxComponent;
};

// Static fixture for test labels; not kept in sync with the app defaults.
// This is a local copy of headerLabelDefaults for test isolation.
const testLabelFixture = {
  search: 'Search',
  noResults: 'No results',
  previousMatch: 'Previous Match',
  nextMatch: 'Next Match',
  close: 'Close',
  matchCase: 'Match Case',
  matchWholeWord: 'Match Whole Word',
  useRegex: 'Use Regular Expression'
} as const;

const defaultLabels = {
  searchLabel: testLabelFixture.search,
  noResultsLabel: testLabelFixture.noResults,
  previousMatchLabel: testLabelFixture.previousMatch,
  nextMatchLabel: testLabelFixture.nextMatch,
  closeLabel: testLabelFixture.close,
  matchCaseLabel: testLabelFixture.matchCase,
  matchWholeWordLabel: testLabelFixture.matchWholeWord,
  useRegexLabel: testLabelFixture.useRegex
} as const;

const defaultColors = {
  backgroundColor: '#1a1a1a',
  foregroundColor: '#ffffff',
  borderColor: '#444444',
  selectionColor: '#264f78',
  font: '14px monospace'
} as const;

const makeProps = (overrides: Partial<SearchBoxProps> = {}): SearchBoxProps => ({
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  results: undefined,
  toggleCaseSensitive: () => {},
  toggleWholeWord: () => {},
  toggleRegex: () => {},
  next: () => {},
  prev: () => {},
  close: () => {},
  ...defaultColors,
  ...defaultLabels,
  ...overrides
});

const renderSearchBox = async (
  overrides: Partial<SearchBoxProps> = {},
  {load = loadSearchBoxComponent, unmount = (root: Root) => root.unmount()} = {}
) => {
  const cleanup = await setupHappyDom();
  let container: HTMLDivElement | undefined;
  let root: Root | undefined;

  const teardown = async () => {
    try {
      const rootToUnmount = root;
      if (rootToUnmount) {
        await act(async () => {
          unmount(rootToUnmount);
          await waitFor(0);
        });
      }
    } finally {
      try {
        container?.remove();
      } finally {
        cleanup();
      }
    }
  };

  try {
    const SearchBoxComponent = await load();
    container = document.createElement('div');
    document.body.append(container);
    // React determines input-event support on its first DOM import.
    const {createRoot} = await import('react-dom/client');
    root = createRoot(container);
    const rootToRender = root;
    await act(async () => {
      rootToRender.render(React.createElement(SearchBoxComponent, makeProps(overrides)));
      await waitFor(0);
    });
    return {container, teardown};
  } catch (error) {
    try {
      await teardown();
    } catch (teardownError) {
      throw new AggregateError([error, teardownError], 'SearchBox setup and teardown failed');
    }
    throw error;
  }
};

test.serial('SearchBox restores the previous document after import failure', async () => {
  const previous = globalThis.document;
  const failure = new Error('component import failed');
  const load = async (): Promise<never> => {
    throw failure;
  };
  await expect(renderSearchBox({}, {load})).rejects.toThrow('component import failed');
  expect(globalThis.document).toBe(previous);
});

test.serial('SearchBox removes its container and restores the document after unmount failure', async () => {
  const previous = globalThis.document;
  const failure = new Error('unmount failed');
  const unmount = (root: Root) => {
    root.unmount();
    throw failure;
  };
  const {container, teardown} = await renderSearchBox({}, {unmount});
  await expect(teardown()).rejects.toThrow('unmount failed');
  expect(container.parentNode).toBeNull();
  expect(globalThis.document).toBe(previous);
});

// ---------------------------------------------------------------------------
// SearchResultsCount
// ---------------------------------------------------------------------------

const searchResultsCountCases: Array<[string, Partial<SearchBoxProps>, string]> = [
  ['shows empty content when results are undefined', {results: undefined}, ''],
  [
    'shows noResultsLabel when result count is zero',
    {results: {resultIndex: 0, resultCount: 0}, noResultsLabel: 'No results'},
    'No results'
  ],
  ['shows one-based index and total when results are present', {results: {resultIndex: 2, resultCount: 7}}, '3 of 7'],
  ['shows "1 of 1" when a single result is found', {results: {resultIndex: 0, resultCount: 1}}, '1 of 1']
];

for (const [description, overrides, expectedTextContent] of searchResultsCountCases) {
  test.serial(`SearchResultsCount ${description}`, async () => {
    const {container, teardown} = await renderSearchBox(overrides);
    try {
      const output = await pollForElement(container, 'output');
      expect(output.textContent.trim()).toBe(expectedTextContent);
    } finally {
      await teardown();
    }
  });
}

// ---------------------------------------------------------------------------
// SearchNavigation – button labels
// ---------------------------------------------------------------------------

type SearchNavigationLabel = 'previousMatchLabel' | 'nextMatchLabel' | 'closeLabel';

const searchNavigationLabelCases: Array<[SearchNavigationLabel, string]> = [
  ['previousMatchLabel', 'Custom Prev Label'],
  ['nextMatchLabel', 'Custom Next Label'],
  ['closeLabel', 'Custom Close Label']
];

for (const [prop, expectedTitle] of searchNavigationLabelCases) {
  test.serial(`SearchNavigation applies ${prop} as a navigation button title`, async () => {
    const {container, teardown} = await renderSearchBox({[prop]: expectedTitle} satisfies Partial<SearchBoxProps>);
    try {
      const button = await pollForElement(container, `button[title="${expectedTitle}"]`);
      expect(button).toBeTruthy();
    } finally {
      await teardown();
    }
  });
}

// ---------------------------------------------------------------------------
// SearchNavigation – button callbacks
// ---------------------------------------------------------------------------

type SearchNavigationCallback = 'prev' | 'next';

/** Callback result the navigation assertions read after the component fires. */
type ReceivedSearchTerm = {term?: string};

const navTermCallbackCases: Array<[SearchNavigationCallback, Exclude<SearchNavigationLabel, 'closeLabel'>, string]> = [
  ['prev', 'previousMatchLabel', 'Custom Prev Callback'],
  ['next', 'nextMatchLabel', 'Custom Next Callback']
];

for (const [callbackProp, labelProp, buttonTitle] of navTermCallbackCases) {
  test.serial(`SearchNavigation invokes the ${callbackProp} callback with the search term`, async () => {
    const searchTerm = 'test-query';
    let called = false;
    // Held on an object rather than in a `let`: the callback is only invoked
    // from the component's own event handling, so control-flow analysis would
    // leave a local narrowed to its initial `null` at the assertion below.
    const received: ReceivedSearchTerm = {};

    const callback = (term?: string) => {
      called = true;
      if (term !== undefined) {
        received.term = term;
      }
    };

    const overrides: Partial<SearchBoxProps> = {};
    if (callbackProp === 'prev') {
      overrides.prev = callback;
    } else {
      overrides.next = callback;
    }
    if (labelProp === 'previousMatchLabel') {
      overrides.previousMatchLabel = buttonTitle;
    } else {
      overrides.nextMatchLabel = buttonTitle;
    }
    const {container, teardown} = await renderSearchBox(overrides);

    try {
      const input = await pollForElement<HTMLInputElement>(container, 'input[type="text"]');

      await act(async () => {
        // Simulate an edit by the browser without updating React's value tracker.
        const prototype = globalThis.window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        if (!setter) throw new Error('Missing native input value setter');
        setter.call(input, searchTerm);
        input.dispatchEvent(new globalThis.window.Event('input', {bubbles: true}));
        // React initialized before a document exists detects text edits on keyup.
        input.dispatchEvent(new globalThis.window.KeyboardEvent('keyup', {key: 'y', bubbles: true}));
        await waitFor(0);
      });

      const button = await pollForElement<HTMLButtonElement>(container, `button[title="${buttonTitle}"]`);
      await act(async () => {
        button.dispatchEvent(new globalThis.window.MouseEvent('click', {bubbles: true}));
        await waitFor(0);
      });

      expect(called).toBe(true);
      expect(received.term).toBe(searchTerm);
    } finally {
      await teardown();
    }
  });
}

test.serial('SearchNavigation invokes the close callback when its button is clicked', async () => {
  let called = false;
  const callback = () => {
    called = true;
  };

  const {container, teardown} = await renderSearchBox({
    close: callback,
    closeLabel: 'Custom Close Callback'
  });

  try {
    const button = await pollForElement(container, 'button[title="Custom Close Callback"]');
    if (button.tagName !== 'BUTTON') {
      throw new TypeError('Expected the close callback control to be a button.');
    }
    expect(button).toBeTruthy();
    await act(async () => {
      button.dispatchEvent(new globalThis.window.MouseEvent('click', {bubbles: true}));
      await waitFor(0);
    });

    expect(called).toBe(true);
  } finally {
    await teardown();
  }
});

// ---------------------------------------------------------------------------
// SearchBox – all eight label props (integration contract for TranslatedSearchBox)
//
// TranslatedSearchBox in lib/components/term.tsx injects these eight labels via
// useTranslation() before passing them to SearchBox. The assertions below
// confirm that each label reaches the correct DOM attribute so locale changes
// propagate end-to-end without further wiring changes.
// ---------------------------------------------------------------------------

test.serial('SearchBox wires searchLabel to the input aria-label and placeholder', async () => {
  const {container, teardown} = await renderSearchBox({searchLabel: 'Find in terminal'});
  try {
    const input = await pollForElement(container, 'input[type="text"]');
    if (input.tagName !== 'INPUT') {
      throw new TypeError('Expected the search control to be an input.');
    }
    expect(input.getAttribute('aria-label')).toBe('Find in terminal');
    expect(input.getAttribute('placeholder')).toBe('Find in terminal');
  } finally {
    await teardown();
  }
});

type SearchBoxToggleLabel = 'matchCaseLabel' | 'matchWholeWordLabel' | 'useRegexLabel';

const searchBoxToggleLabelCases: Array<[SearchBoxToggleLabel, string]> = [
  ['matchCaseLabel', 'Custom Match Case Label'],
  ['matchWholeWordLabel', 'Custom Whole Word Label'],
  ['useRegexLabel', 'Custom Regex Label']
];

for (const [prop, expectedTitle] of searchBoxToggleLabelCases) {
  test.serial(`SearchBox wires ${prop} to its toggle button title`, async () => {
    const {container, teardown} = await renderSearchBox({[prop]: expectedTitle} satisfies Partial<SearchBoxProps>);
    try {
      const button = await pollForElement(container, `button[title="${expectedTitle}"]`);
      expect(button).toBeTruthy();
    } finally {
      await teardown();
    }
  });
}

test.serial(
  'SearchBox toggle buttons reflect aria-pressed state from caseSensitive, wholeWord, and regex props',
  async () => {
    const {container, teardown} = await renderSearchBox({
      caseSensitive: true,
      wholeWord: true,
      regex: false,
      matchCaseLabel: 'Aria Match Case',
      matchWholeWordLabel: 'Aria Whole Word',
      useRegexLabel: 'Aria Regex'
    });
    try {
      const matchCaseBtn = await pollForElement(container, 'button[title="Aria Match Case"]');
      const wholeWordBtn = await pollForElement(container, 'button[title="Aria Whole Word"]');
      const regexBtn = await pollForElement(container, 'button[title="Aria Regex"]');

      expect(matchCaseBtn.getAttribute('aria-pressed')).toBe('true');
      expect(wholeWordBtn.getAttribute('aria-pressed')).toBe('true');
      expect(regexBtn.getAttribute('aria-pressed')).toBe('false');
    } finally {
      await teardown();
    }
  }
);

test.serial('SearchBox output element carries aria-live polite for screen-reader announcements', async () => {
  const {container, teardown} = await renderSearchBox();
  try {
    const output = await pollForElement(container, 'output');
    expect(output.getAttribute('aria-live')).toBe('polite');
    expect(output.getAttribute('aria-atomic')).toBe('true');
  } finally {
    await teardown();
  }
});
