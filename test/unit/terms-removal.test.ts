/** @file Check session removal during the gap before a terminal mounts. */
import Immutable from 'seamless-immutable';
import {expect, mock, test} from 'bun:test';
import type {TermsProps, session} from '../../typings/hyper';
import {registerModuleMock} from '../testUtils/mock-module';

registerModuleMock('../../lib/utils/plugins', () => ({
  getTermGroupProps: () => ({}),
  decorate: (component: unknown) => component
}));
registerModuleMock('../../lib/components/term-group', () => ({default: () => null}));

test('removing a session before its TermGroup reports a terminal is safe', async () => {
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
  expect(terms.getTermByUid('pending')).toBeUndefined();
  // SAFETY: The update hook only iterates the previous sessions map.
  expect(() => terms.componentDidUpdate(previous as TermsProps)).not.toThrow();
});
