/** @file Check session removal before and after a terminal registers. */
import Immutable from 'seamless-immutable';
import {expect, mock, test} from 'bun:test';
import type Term from '../../lib/components/term';
import type {TermsProps, session} from '../../typings/hyper';
import {registerModuleMock} from '../testUtils/mock-module';

registerModuleMock('../../lib/utils/plugins', () => ({
  getTermGroupProps: () => ({}),
  decorate: (component: unknown) => component
}));
registerModuleMock('../../lib/components/term-group', () => ({default: () => null}));

async function removalFixture() {
  const {default: Terms} = await import('../../lib/components/terms');
  const current: Pick<TermsProps, 'sessions' | 'ref_'> = {
    sessions: Immutable<Partial<Record<string, session>>>({}),
    ref_: mock()
  };
  const previous = {
    ...current,
    sessions: current.sessions.set('pending', {
      uid: 'pending',
      title: '',
      cols: null,
      rows: null,
      cleared: false,
      search: false,
      shell: '',
      pid: null,
      profile: ''
    })
  };
  // SAFETY: Construction reads only ref_ and cleanup reads only sessions.
  const terms = new Terms(current as TermsProps, undefined);
  // SAFETY: The update hook only iterates the previous sessions map.
  return {terms, remove: () => terms.componentDidUpdate(previous as TermsProps)};
}

test('removing a session before its TermGroup reports a terminal is safe', async () => {
  const {terms, remove} = await removalFixture();
  expect(terms.getTermByUid('pending')).toBeUndefined();
  expect(remove).not.toThrow();
});

test('removing a registered session disposes and forgets its terminal', async () => {
  const {terms, remove} = await removalFixture();
  const dispose = mock(() => {});
  const terminal: Pick<Term['term'], 'dispose'> = {dispose};
  // SAFETY: Registration stores the reference and removal only calls term.dispose().
  const registered = {term: terminal} as Term;
  terms.onRef('pending', registered);
  expect(terms.getTermByUid('pending')).toBe(registered);
  remove();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(terms.getTermByUid('pending')).toBeUndefined();
});
